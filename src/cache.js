// Cache mémoire LRU avec TTL optionnel — volontairement JAMAIS persisté sur
// disque (PRD §8.3 : traitement en mémoire de session, pas de persistance).

export function createCache({ max = 200, ttlMs = null } = {}) {
  const map = new Map();

  return {
    get(key) {
      const entry = map.get(key);
      if (!entry) return undefined;
      if (ttlMs && Date.now() - entry.at > ttlMs) {
        map.delete(key);
        return undefined;
      }
      // LRU : l'entrée lue redevient la plus récente
      map.delete(key);
      map.set(key, entry);
      return entry.value;
    },

    set(key, value) {
      if (map.has(key)) map.delete(key);
      map.set(key, { value, at: Date.now() });
      if (map.size > max) map.delete(map.keys().next().value); // éviction du plus ancien
    },

    get size() {
      return map.size;
    },
  };
}

/** Empreinte stable et compacte d'une géométrie (clé de cache). */
export function geometryHash(geometry) {
  const str = JSON.stringify(geometry.coordinates);
  let h1 = 2166136261, h2 = 5381;
  for (let i = 0; i < str.length; i++) {
    const c = str.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 16777619);
    h2 = (Math.imul(h2, 33) + c) | 0;
  }
  return `${(h1 >>> 0).toString(36)}${(h2 >>> 0).toString(36)}`;
}
