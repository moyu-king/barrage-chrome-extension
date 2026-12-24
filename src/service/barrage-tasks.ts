import type { BarrageParams } from './barrage'
import type { BarrageResponse } from '@/shared/models'

interface Subscriber {
  tabId?: number
  respond: (response: BarrageResponse) => void
}

interface Task {
  controller: AbortController
  subscribers: Map<string, Subscriber>
  timeout: ReturnType<typeof setTimeout>
  idle?: ReturnType<typeof setTimeout>
}

type FetchBarrages = (params: BarrageParams, signal: AbortSignal) => Promise<BarrageResponse>

export function createBarrageTasks(fetch: FetchBarrages, timeoutMs = 90_000) {
  const tasks = new Map<string, Task>()
  const cancelled: BarrageResponse = { status: 0, message: '弹幕请求已取消', data: [] }

  function reply(subscriber: Subscriber, result: BarrageResponse) {
    try {
      subscriber.respond(result)
    }
    catch {
      // 标签页可能已关闭；单个响应通道失效不能影响同一集的其他订阅者。
    }
  }

  function finish(key: string, task: Task, result: BarrageResponse) {
    if (tasks.get(key) !== task)
      return
    tasks.delete(key)
    clearTimeout(task.timeout)
    clearTimeout(task.idle)
    for (const subscriber of task.subscribers.values())
      reply(subscriber, result)
    task.subscribers.clear()
  }

  /** 同一集只抓一次。每个调用方单独持有响应通道，取消一页不影响另一页。 */
  function subscribeBarrages(params: BarrageParams, id: string, subscriber: Subscriber) {
    const key = JSON.stringify([params.platform, params.vid, params.duration])
    const running = tasks.get(key)
    if (running) {
      clearTimeout(running.idle)
      running.subscribers.set(id, subscriber)
      return
    }

    const controller = new AbortController()
    const task: Task = {
      controller,
      subscribers: new Map([[id, subscriber]]),
      timeout: setTimeout(() => {
        controller.abort()
        finish(key, task, { status: 0, message: '弹幕加载超时，请重新选择本集', data: [] })
      }, timeoutMs),
    }
    tasks.set(key, task)
    void fetch(params, controller.signal).then(
      result => finish(key, task, result),
      () => finish(key, task, { status: 0, message: '弹幕获取失败，请重试', data: [] }),
    )
  }

  function cancelBarrages(id: string, switching = false) {
    for (const [key, task] of tasks) {
      const subscriber = task.subscribers.get(id)
      if (!subscriber)
        continue
      task.subscribers.delete(id)
      reply(subscriber, cancelled)
      if (!task.subscribers.size) {
        const abort = () => {
          task.controller.abort()
          finish(key, task, cancelled)
        }
        // 快速 A → B → A 允许复用第一份请求；重置、返回和卸载则立即中止。
        if (switching)
          task.idle = setTimeout(abort, 250)
        else
          abort()
      }
      return
    }
  }

  function cancelTabBarrages(tabId: number) {
    for (const task of tasks.values()) {
      for (const [id, sub] of task.subscribers) {
        if (sub.tabId === tabId)
          cancelBarrages(id)
      }
    }
  }

  return { subscribeBarrages, cancelBarrages, cancelTabBarrages }
}
