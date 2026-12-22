export {
  setCache,
  getCache,
  invalidateKey,
  invalidateByKey,
  invalidateByTxHash,
  invalidateEntry,
  clearByType,
  clearAll,
  getCacheStats,
  getHitMissRatio,
  resetCacheStats,
  getOrFetchWithLock,
  invalidateByTag,
} from "./manager";
export type { CacheSetOptions, CacheTtlTier } from "./manager";
