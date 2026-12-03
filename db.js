// IndexedDB wrapper. Everything face-related lives only here, on the device.
const NAME = 'face-roaster';
let dbp;

const open = () => (dbp ??= new Promise((ok, fail) => {
  const r = indexedDB.open(NAME, 1);
  r.onupgradeneeded = () => {
    r.result.createObjectStore('people', { keyPath: 'id' }); // {id, name, kind, descriptors[]}
    r.result.createObjectStore('kv');                        // custom roast lines
  };
  r.onsuccess = () => ok(r.result);
  r.onerror = () => fail(r.error);
}));

async function run(store, mode, fn) {
  const db = await open();
  return new Promise((ok, fail) => {
    const t = db.transaction(store, mode);
    const req = fn(t.objectStore(store));
    t.oncomplete = () => ok(req.result);
    t.onerror = t.onabort = () => fail(t.error);
  });
}

export const getPeople = () => run('people', 'readonly', s => s.getAll());
export const putPerson = p => run('people', 'readwrite', s => s.put(p));
export const delPerson = id => run('people', 'readwrite', s => s.delete(id));
export const kvGet = k => run('kv', 'readonly', s => s.get(k));
export const kvSet = (k, v) => run('kv', 'readwrite', s => s.put(v, k));

export async function eraseAll() {
  if (dbp) (await dbp).close();
  dbp = null;
  await new Promise(done => {
    const r = indexedDB.deleteDatabase(NAME);
    r.onsuccess = r.onerror = r.onblocked = () => done();
  });
}
