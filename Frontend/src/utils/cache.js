const cache = new Map();
export const cachedApiCall = async (key, apiCall, ttl = 60000) => {
  if (cache.has(key) && Date.now() - cache.get(key).timestamp < ttl) {
    return cache.get(key).data;
  }
  const data = await apiCall();
  cache.set(key, { data, timestamp: Date.now() });
  return data;
};