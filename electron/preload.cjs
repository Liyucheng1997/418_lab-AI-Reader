const { contextBridge, ipcRenderer, webUtils } = require('electron')

const invoke = (ch, ...args) => ipcRenderer.invoke(ch, ...args)

contextBridge.exposeInMainWorld('api', {
  getLibrary: () => invoke('lib:get'),
  pendingFiles: () => invoke('app:pending-files'),
  onOpenFiles: fn => ipcRenderer.on('app:open-files', (_e, files) => fn(files)),
  pathForFile: file => webUtils.getPathForFile(file),

  importDialog: (folderId, kind) => invoke('books:import-dialog', folderId, kind),
  importPaths: (paths, folderId) => invoke('books:import-paths', paths, folderId),
  reportReading: (id, patch) => invoke('reading:progress', id, patch),
  readingDays: () => invoke('reading:days'),
  updateBooks: (ids, patch) => invoke('books:update', ids, patch),
  addToFolder: (ids, folderId) => invoke('books:add-to-folder', ids, folderId),
  removeFromFolder: (ids, folderId) => invoke('books:remove-from-folder', ids, folderId),
  deleteBooks: ids => invoke('books:delete', ids),
  purgeBooks: ids => invoke('books:purge', ids),
  saveCover: (id, bytes) => invoke('books:save-cover', id, bytes),
  revealBook: id => invoke('books:reveal', id),
  getBook: id => invoke('books:get', id),
  patchBook: (id, patch) => invoke('books:patch', id, patch),
  keepLocal: (ids, keep) => invoke('books:keep-local', ids, keep),
  findCover: id => invoke('books:find-cover', id),
  folderLocal: (id, keep) => invoke('folders:local', id, keep),
  onBookUpdated: fn => ipcRenderer.on('book:updated', (_e, book) => fn(book)),
  dataInfo: () => invoke('data:info'),
  moveData: target => invoke('data:move', target),
  backupList: () => invoke('backup:list'),
  backupOpen: () => invoke('backup:open'),
  backupRestore: name => invoke('backup:restore', name),
  backupRecovered: () => invoke('backup:recovered'),
  openDataDir: () => invoke('data:open'),

  linkedList: () => invoke('linked:list'),
  linkedAdd: () => invoke('linked:add'),
  linkedRescan: rootId => invoke('linked:rescan', rootId),
  linkedRemove: rootId => invoke('linked:remove', rootId),
  onLibChanged: fn => ipcRenderer.on('lib:changed', (_e, snap) => fn(snap)),

  createFolder: (name, parentId) => invoke('folders:create', name, parentId),
  updateFolder: (id, patch) => invoke('folders:update', id, patch),
  moveFolder: (id, parentId, beforeId) => invoke('folders:move', id, parentId, beforeId),
  deleteFolder: id => invoke('folders:delete', id),

  getAnnotations: bookId => invoke('ann:get', bookId),
  setAnnotations: (bookId, list) => invoke('ann:set', bookId, list),
  allAnnotations: () => invoke('ann:all'),
  getChat: bookId => invoke('chat:get', bookId),
  lookupBook: id => invoke('library:book-info', id),
  verifyFiles: ids => invoke('library:verify-files', ids),
  setChat: (bookId, messages) => invoke('chat:set', bookId, messages),
  getMindMap: bookId => invoke('mindmap:get', bookId),
  setMindMap: (bookId, doc) => invoke('mindmap:set', bookId, doc),
  getTranslations: bookId => invoke('trans:get', bookId),
  addTranslations: (bookId, entries) => invoke('trans:add', bookId, entries),

  setSettings: patch => invoke('settings:set', patch),
  setOverlay: dark => invoke('win:overlay', dark),
  toggleFullscreen: () => invoke('win:fullscreen'),
  saveText: (name, content) => invoke('file:save-text', name, content),
  saveBinary: (name, bytes) => invoke('file:save-binary', name, bytes),
  openExternal: url => invoke('shell:open', url),

  appVersion: () => invoke('app:version'),
  updateState: () => invoke('update:state'),
  checkUpdate: () => invoke('update:check'),
  installUpdate: () => invoke('update:install'),
  onUpdateState: fn => {
    const listener = (_e, state) => fn(state)
    ipcRenderer.on('update:state', listener)
    return () => ipcRenderer.removeListener('update:state', listener)
  },

  ttsSynth: text => invoke('tts:synth', text),
  ttsCancel: () => invoke('tts:cancel'),
  ttsEdgeSynth: (text, voice) => invoke('tts:edge-synth', text, voice),
  ttsEdgeVoices: () => invoke('tts:edge-voices'),
  ttsVoices: cfg => invoke('tts:voices', cfg),
  ttsStatus: cfg => invoke('tts:status', cfg),
  ttsPickFile: kind => invoke('tts:pick-file', kind),

  ocrGet: bookId => invoke('ocr:get', bookId), // 以前识别好的扫描页文字（只读）

  // PDF 转 EPUB
  convertStatus: start => invoke('convert:status', start),
  convertList: () => invoke('convert:list'),
  convertStart: (bookIds, force) => invoke('convert:start', bookIds, force),
  convertAction: (jobId, action) => invoke('convert:action', jobId, action),
  convertLog: jobId => invoke('convert:log', jobId),
  convertPickEngine: () => invoke('convert:pick-engine'),
  onConvertJobs: fn => ipcRenderer.on('convert:jobs', (_e, list) => fn(list)),
  onConvertDone: fn => ipcRenderer.on('convert:done', (_e, ev) => fn(ev)),

  // 整本翻译
  bookTransList: () => invoke('book-trans:list'),
  bookTransInspect: id => invoke('book-trans:inspect', id),
  bookTransNames: srcId => invoke('book-trans:names', srcId),
  bookTransSource: (id, files) => invoke('book-trans:source', id, files),
  bookTransStart: o => invoke('book-trans:start', o),
  bookTransAction: (bookId, action) => invoke('book-trans:action', bookId, action),
  onBookTransJobs: fn => ipcRenderer.on('book-trans:jobs', (_e, list) => fn(list)),
  onBookTransDone: fn => ipcRenderer.on('book-trans:done', (_e, job) => fn(job)),

  recGet: () => invoke('rec:get'),
  zlibState: () => invoke('zlib:state'),
  zlibSave: cfg => invoke('zlib:save', cfg),
  zlibClear: () => invoke('zlib:clear'),
  zlibTest: () => invoke('zlib:test'),
  recRefresh: wish => invoke('rec:refresh', wish),
  recDismiss: id => invoke('rec:dismiss', id),
  recDownload: id => invoke('rec:download', id),
  recLibAI: wish => invoke('rec:lib-ai', wish),
  recLibDismiss: bookId => invoke('rec:lib-dismiss', bookId),

  aiModels: cfg => invoke('ai:models', cfg),
  aiSubStatus: () => invoke('ai:sub-status'),
  aiChat: (reqId, payload) => invoke('ai:chat', reqId, payload),
  aiAbort: reqId => invoke('ai:abort', reqId),
  onAiDelta: fn => {
    const listener = (_e, reqId, text) => fn(reqId, text)
    ipcRenderer.on('ai:delta', listener)
    return () => ipcRenderer.removeListener('ai:delta', listener)
  },
})
