// PDF.js and other consumers may use collection upsert methods on older WebKit.
// Use the built-in operations directly so overridden instance methods cannot change semantics.
const mapHas = Map.prototype.has;
const mapGet = Map.prototype.get;
const mapSet = Map.prototype.set;
const weakHas = WeakMap.prototype.has;
const weakGet = WeakMap.prototype.get;
const weakSet = WeakMap.prototype.set;

function defineMissing(prototype: object, name: string, value: Function) {
  if ((prototype as Record<string, unknown>)[name] === undefined) {
    Object.defineProperty(prototype, name, { value, writable: true, configurable: true });
  }
}

defineMissing(Map.prototype, 'getOrInsert', function (this: Map<unknown, unknown>, key: unknown, value: unknown) {
  if (mapHas.call(this, key)) return mapGet.call(this, key);
  mapSet.call(this, key, value);
  return value;
});

defineMissing(Map.prototype, 'getOrInsertComputed', function (this: Map<unknown, unknown>, key: unknown, callback: (key: unknown) => unknown) {
  const exists = mapHas.call(this, key);
  if (typeof callback !== 'function') throw new TypeError('callback must be callable');
  if (exists) return mapGet.call(this, key);
  const canonicalKey = key === 0 ? 0 : key;
  const value = callback(canonicalKey);
  mapSet.call(this, canonicalKey, value);
  return value;
});

defineMissing(WeakMap.prototype, 'getOrInsert', function (this: WeakMap<WeakKey, unknown>, key: WeakKey, value: unknown) {
  if (weakHas.call(this, key)) return weakGet.call(this, key);
  weakSet.call(this, key, value);
  return value;
});

defineMissing(WeakMap.prototype, 'getOrInsertComputed', function (this: WeakMap<WeakKey, unknown>, key: WeakKey, callback: (key: WeakKey) => unknown) {
  const exists = weakHas.call(this, key);
  // Validate weak keys before invoking the callback, including symbol support in the host.
  weakSet.call(new WeakMap(), key, true);
  if (typeof callback !== 'function') throw new TypeError('callback must be callable');
  if (exists) return weakGet.call(this, key);
  const value = callback(key);
  weakSet.call(this, key, value);
  return value;
});
