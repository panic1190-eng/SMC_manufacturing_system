import type { CloudMixSheet } from './types'

const DB_NAME = 'smc-local-sheets-v1'
const STORE_NAME = 'sheets'

interface StoredLocalSheet {
  meta: CloudMixSheet
  blob: Blob
}

const blobUrlCache = new Map<string, string>()

function openIDB(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 1)
    req.onerror = () => reject(new Error('로컬 파일 저장소(IndexedDB)를 열 수 없습니다.'))
    req.onupgradeneeded = () => {
      const db = req.result
      if (!db.objectStoreNames.contains(STORE_NAME)) {
        db.createObjectStore(STORE_NAME, { keyPath: 'meta.id' })
      }
    }
    req.onsuccess = () => resolve(req.result)
  })
}

function sortSheets(list: CloudMixSheet[]): CloudMixSheet[] {
  return [...list].sort((a, b) => {
    if (a.is_pinned !== b.is_pinned) return a.is_pinned ? -1 : 1
    return b.uploaded_at.localeCompare(a.uploaded_at)
  })
}

export async function listLocalSheets(): Promise<CloudMixSheet[]> {
  try {
    const db = await openIDB()
    return await new Promise<CloudMixSheet[]>((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readonly')
      const req = tx.objectStore(STORE_NAME).getAll()
      req.onerror = () => reject(new Error('로컬 배합지시서 목록을 읽지 못했습니다.'))
      req.onsuccess = () => {
        const rows = (req.result as StoredLocalSheet[]) ?? []
        const metas: CloudMixSheet[] = []
        for (const r of rows) {
          if (r?.meta?.id && r.blob) {
            if (!blobUrlCache.has(r.meta.id)) {
              blobUrlCache.set(r.meta.id, URL.createObjectURL(r.blob))
            }
            metas.push(r.meta)
          }
        }
        resolve(sortSheets(metas))
      }
    })
  } catch {
    return []
  }
}

export async function saveLocalSheet(
  file: File,
  metaInput: {
    title: string
    mix_no: string
    recipe_name: string
    work_date: string
    batches: number
    note: string
    is_pinned: boolean
    uploaded_by: string
    mime: string
  },
): Promise<CloudMixSheet> {
  const id = `local-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`
  const meta: CloudMixSheet = {
    id,
    title: metaInput.title,
    mix_no: metaInput.mix_no,
    recipe_name: metaInput.recipe_name,
    work_date: metaInput.work_date,
    batches: metaInput.batches,
    note: metaInput.note,
    file_name: file.name,
    file_type: metaInput.mime,
    file_size: file.size,
    storage_path: `local://${id}`,
    is_pinned: metaInput.is_pinned,
    uploaded_by: metaInput.uploaded_by,
    uploaded_at: new Date().toISOString(),
  }
  const db = await openIDB()
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readwrite')
    tx.objectStore(STORE_NAME).put({ meta, blob: file } satisfies StoredLocalSheet)
    tx.oncomplete = () => resolve()
    tx.onerror = () => reject(new Error('로컬 저장소에 배합지시서를 저장하지 못했습니다.'))
  })
  blobUrlCache.set(id, URL.createObjectURL(file))
  return meta
}

export async function updateLocalSheet(
  id: string,
  patch: Partial<Pick<CloudMixSheet, 'title' | 'mix_no' | 'recipe_name' | 'work_date' | 'batches' | 'note' | 'is_pinned'>>,
): Promise<CloudMixSheet | null> {
  const db = await openIDB()
  return await new Promise<CloudMixSheet | null>((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readwrite')
    const store = tx.objectStore(STORE_NAME)
    const getReq = store.get(id)
    getReq.onerror = () => reject(new Error('항목을 찾을 수 없습니다.'))
    getReq.onsuccess = () => {
      const rec = getReq.result as StoredLocalSheet | undefined
      if (!rec) {
        resolve(null)
        return
      }
      const nextMeta: CloudMixSheet = { ...rec.meta, ...patch }
      store.put({ ...rec, meta: nextMeta })
      tx.oncomplete = () => resolve(nextMeta)
    }
  })
}

export async function deleteLocalSheet(id: string): Promise<void> {
  const db = await openIDB()
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readwrite')
    tx.objectStore(STORE_NAME).delete(id)
    tx.oncomplete = () => resolve()
    tx.onerror = () => reject(new Error('로컬 배합지시서 삭제에 실패했습니다.'))
  })
  const url = blobUrlCache.get(id)
  if (url) {
    URL.revokeObjectURL(url)
    blobUrlCache.delete(id)
  }
}

export function getLocalSheetUrl(storagePath: string): string {
  if (!storagePath.startsWith('local://')) return ''
  const id = storagePath.slice('local://'.length)
  return blobUrlCache.get(id) ?? ''
}
