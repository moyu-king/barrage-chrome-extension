import type { Video } from '@/shared/models'
import { MessageType } from '@/message-type'
import {
  createVideo,
  deleteVideo,
  getAllBarrages,
  getAllVideos,
  getEpisodes,
  getTencentEmojis,
  searchVideos,
  updateVideo,
} from '@/service'

export { MessageType }

// 请求拦截
const rules = [
  {
    id: 1,
    priority: 1,
    action: {
      type: 'modifyHeaders',
      requestHeaders: [
        {
          header: 'referer',
          operation: 'set',
          value: 'https://v.qq.com',
        },
        {
          header: 'origin',
          operation: 'set',
          value: 'https://v.qq.com',
        },
      ],
    },
    condition: {
      urlFilter: 'video.qq.com',
      resourceTypes: ['xmlhttprequest'],
    },
  },
  {
    id: 2,
    priority: 1,
    action: {
      type: 'modifyHeaders',
      requestHeaders: [
        {
          header: 'referer',
          operation: 'set',
          value: 'https://www.bilibili.com',
        },
      ],
    },
    condition: {
      urlFilter: 'bilibili.com',
      resourceTypes: ['xmlhttprequest'],
    },
  },
  {
    id: 3,
    priority: 1,
    action: {
      type: 'modifyHeaders',
      requestHeaders: [
        {
          header: 'referer',
          operation: 'set',
          value: 'https://www.iqiyi.com',
        },
        {
          header: 'origin',
          operation: 'set',
          value: 'https://www.iqiyi.com',
        },
      ],
    },
    condition: {
      urlFilter: 'iqiyi.com',
      resourceTypes: ['xmlhttprequest'],
    },
  },
] as Array<chrome.declarativeNetRequest.Rule>

chrome.runtime.onInstalled?.addListener(() => {
  chrome.declarativeNetRequest.updateDynamicRules({
    removeRuleIds: [1, 2, 3],
    addRules: rules,
  })
})

// 仅在事务成功后广播。由后台发起，不依赖 popup 或发起操作的组件仍然存活。
function broadcastVideoChange(change: { video: Video, renamed?: boolean } | { deletedId: number }) {
  const payload = { type: MessageType.SYNC_CONTENT_DATA, ...change }
  chrome.tabs.query({}, (tabs) => {
    for (const tab of tabs) {
      if (tab.id == null || !tab.url || !/^(?:https?|file):/i.test(tab.url))
        continue
      chrome.tabs.sendMessage(tab.id, payload, () => {
        // 未注入内容脚本（例如未允许访问本地文件）的标签页无需处理。
        void chrome.runtime.lastError
      })
    }
  })
}

// addListener回调函数建议不加async，会改变sendResponse的执行时机
chrome.runtime.onMessage.addListener((message, _, sendResponse) => {
  switch (message.type) {
    case MessageType.GET_VIDEOS: {
      getAllVideos().then((response) => {
        sendResponse(response)
      })
      break
    }
    case MessageType.GET_BARRAGES: {
      const { params } = message
      if (!params) {
        sendResponse({ status: 0, message: '参数不完整', data: [] })
      }
      else {
        getAllBarrages(params).then((response) => {
          sendResponse(response)
        })
      }
      break
    }
    case MessageType.GET_EPISODES: {
      const { id } = message
      if (!id) {
        sendResponse({ status: 0, message: '参数不完整', data: [] })
      }
      else {
        getEpisodes(id).then((response) => {
          sendResponse(response)
        })
      }
      break
    }
    case MessageType.CREATE_VIDEO: {
      const { data } = message
      createVideo(data).then((response) => {
        if (response.status === 1 && response.data)
          broadcastVideoChange({ video: response.data })
        sendResponse(response)
      })
      break
    }
    case MessageType.GET_VIDEO_EMOJI: {
      const { id } = message
      getTencentEmojis(id).then((response) => {
        sendResponse(response)
      })
      break
    }
    case MessageType.DELETE_VIDEO: {
      const { id } = message
      deleteVideo(id).then((response) => {
        if (response.status === 1)
          broadcastVideoChange({ deletedId: id })
        sendResponse(response)
      })
      break
    }
    case MessageType.UPDATE_VIDEO: {
      const { data, id } = message
      updateVideo(id, data).then((response) => {
        if (response.status === 1 && response.data)
          broadcastVideoChange({ video: response.data, renamed: true })
        sendResponse(response)
      })
      break
    }
    case MessageType.SEARCH_VIDEO: {
      const { platform, keyword, page } = message
      searchVideos(platform, keyword, page).then((response) => {
        sendResponse(response)
      })
      break
    }
  }

  return true // 异步调用sendResponse
})
