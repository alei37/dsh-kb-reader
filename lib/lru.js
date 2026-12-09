/**
 * lib/lru.js — 极简有界 LRU。
 *
 * 只为「页级缓存」这种小而多的数据准备：Map 的插入顺序就是 LRU 顺序，
 * 命中时 delete+set 挪到队尾，超限从队头淘汰。没有定时器、没有依赖。
 */
export function createLruCache(limit = 200) {
  const max = Math.max(1, Math.floor(Number(limit)) || 1);
  const map = new Map();
  return {
    get limit() { return max; },
    get size() { return map.size; },
    has(key) { return map.has(key); },
    get(key) {
      if (!map.has(key)) return undefined;
      const value = map.get(key);
      map.delete(key);
      map.set(key, value);
      return value;
    },
    set(key, value) {
      if (map.has(key)) map.delete(key);
      map.set(key, value);
      while (map.size > max) {
        const oldest = map.keys().next().value;
        map.delete(oldest);
      }
    },
    delete(key) { return map.delete(key); },
    clear() { map.clear(); },
    keys() { return map.keys(); },
  };
}
