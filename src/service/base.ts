import type { DBSchema, IDBPDatabase } from 'idb'
import type { Video } from '@/shared/models'

import axios from 'axios'
import { openDB } from 'idb'

export const instance = axios.create({ timeout: 12_000 })

instance.interceptors.response.use(
  (response) => {
    return Promise.resolve(response.data)
  },
  (error) => {
    return Promise.reject(error)
  },
)

/* ==================== indexDB ==================== */
export interface IDB extends DBSchema {
  videos: {
    key: number
    value: Video
  }
}

let idb: Promise<IDBPDatabase<IDB>> | null = null

export function getDB() {
  if (!idb) {
    idb = openDB<IDB>(
      'barrage_database',
      1,
      {
        upgrade(db) {
          if (!db.objectStoreNames.contains('videos')) {
            db.createObjectStore('videos', { keyPath: 'id', autoIncrement: true })
          }
        },
      },
    )
  }

  return idb
}
