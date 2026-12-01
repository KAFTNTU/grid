(() => {
  'use strict';

  const catalogKey = 'grid_master_projects_v1';
  const defaultId = 'main';
  const defaultProject = { id: defaultId, name: 'Основний проєкт', author: '', createdAt: new Date().toISOString() };

  function catalog() {
    try {
      const saved = JSON.parse(localStorage.getItem(catalogKey));
      if (saved?.projects?.some(project => project.id === defaultId)) return saved;
    } catch {}
    return { activeId: defaultId, projects: [defaultProject] };
  }

  function saveCatalog(value) {
    localStorage.setItem(catalogKey, JSON.stringify(value));
  }

  const initial = catalog();
  let activeId = initial.projects.some(project => project.id === initial.activeId) ? initial.activeId : defaultId;
  if (initial.projects[0] === defaultProject) {
    try { saveCatalog(initial); } catch {}
  }

  const list = () => catalog().projects;
  const get = id => list().find(project => project.id === id);
  const active = () => get(activeId) || get(defaultId);
  const key = legacyKey => activeId === defaultId ? legacyKey : 'grid_project:' + activeId + ':' + legacyKey;

  function select(id) {
    const current = catalog();
    if (!current.projects.some(project => project.id === id)) throw new Error('Проєкт не знайдено.');
    saveCatalog({ ...current, activeId: id });
    activeId = id;
  }

  function create(name, author) {
    const current = catalog();
    const project = { id: crypto.randomUUID(), name, author, createdAt: new Date().toISOString() };
    saveCatalog({ activeId: project.id, projects: [...current.projects, project] });
    activeId = project.id;
  }

  function update(id, name, author) {
    const current = catalog();
    const projects = current.projects.map(project => project.id === id ? { ...project, name, author } : project);
    saveCatalog({ ...current, projects });
  }

  let openingDatabase;

  function database() {
    openingDatabase ??= new Promise((resolve, reject) => {
      const request = indexedDB.open('grid-master-files', 1);
      request.onupgradeneeded = () => {
        const files = request.result.createObjectStore('files', { keyPath: 'id' });
        files.createIndex('projectId', 'projectId');
      };
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    }).catch(error => {
      openingDatabase = null;
      throw error;
    });
    return openingDatabase;
  }

  async function useFiles(mode, action) {
    const db = await database();
    return new Promise((resolve, reject) => {
      const transaction = db.transaction('files', mode);
      transaction.onabort = () => reject(transaction.error || new Error('Не вдалося зберегти зміни.'));
      let request;
      try {
        request = action(transaction.objectStore('files'));
      } catch (error) {
        transaction.abort();
        reject(error);
        return;
      }
      transaction.oncomplete = () => resolve(request?.result);
    });
  }

  async function files(projectId) {
    const entries = await useFiles('readonly', store => store.index('projectId').getAll(projectId));
    return entries.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }

  function addFiles(project, files) {
    const createdAt = new Date().toISOString();
    return useFiles('readwrite', store => {
      for (const { name, blob } of files) {
        store.add({ id: crypto.randomUUID(), projectId: project.id, name, blob, author: project.author, createdAt });
      }
    });
  }

  const removeFile = id => useFiles('readwrite', store => store.delete(id));

  function download(name, blob) {
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = name;
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  function exportFile(project, name, blob) {
    download(name, blob);
    return project ? addFiles(project, [{ name, blob }]) : Promise.resolve();
  }

  window.GridProjects = { list, get, active, key, select, create, update, files, addFiles, removeFile, download, exportFile };
})();
