const MAX_FETCH_ATTEMPTS = 3

// 所有标签页共用 12 个网络槽位；退避期间不占用槽位。
const MAX_ACTIVE_REQUESTS = 12
const queue = new Set<() => void>()
let activeRequests = 0

async function runLimited<T>(request: () => Promise<T>, signal: AbortSignal) {
  signal.throwIfAborted()
  if (activeRequests >= MAX_ACTIVE_REQUESTS) {
    await new Promise<void>((resolve, reject) => {
      function start() {
        signal.removeEventListener('abort', cancel)
        resolve()
      }
      function cancel() {
        queue.delete(start)
        reject(signal.reason)
      }
      queue.add(start)
      signal.addEventListener('abort', cancel, { once: true })
    })
  }
  else {
    activeRequests++
  }
  try {
    signal.throwIfAborted()
    return await request()
  }
  finally {
    // 直接移交槽位，避免唤醒下一项后新请求插队。
    const next = queue.values().next().value
    if (next) {
      queue.delete(next)
      next()
    }
    else {
      activeRequests--
    }
  }
}

function wait(ms: number, signal: AbortSignal) {
  return new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', cancel)
      resolve()
    }, ms)
    function cancel() {
      clearTimeout(timer)
      reject(signal.reason)
    }
    signal.addEventListener('abort', cancel, { once: true })
  })
}

export async function requestWithRetry<T>(signal: AbortSignal, request: () => Promise<T>): Promise<T | null> {
  for (let attempt = 0; attempt < MAX_FETCH_ATTEMPTS; attempt++) {
    try {
      return await runLimited(request, signal)
    }
    catch (error) {
      signal.throwIfAborted()
      const status = (error as { response?: { status: number } })?.response?.status ?? 0
      if (status >= 400 && status < 500 && status !== 408 && status !== 429)
        break
      if (attempt < MAX_FETCH_ATTEMPTS - 1)
        await wait(250 * 2 ** attempt, signal)
    }
  }

  // null 表示分段失败，不能与成功但无弹幕的 [] 混淆。
  return null
}
