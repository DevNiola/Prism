export {
  getRedis,
  closeRedis,
  getCircuitBreakerState,
  isHealthy,
  getStatus,
  checkStartupHealth,
  startHealthCheck,
  stopHealthCheck,
  cacheSet,
  cacheGet,
  cacheDel,
  acquireLock,
  incrBy,
  decrBy,
  getNumber,
  setExpiry,
  scanKeys,
} from "./client";

export type { RedisStatus, CircuitBreakerState, PendingMutation } from "./client";
