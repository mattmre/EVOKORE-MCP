'use strict';
// Accidental-access guard for instrumented Node tests, not an OS sandbox.
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { fileURLToPath } = require('node:url');
const { syncBuiltinESMExports } = require('node:module');
const key = Symbol.for('evokore.test.runtimeHomeGuard');
if (!globalThis[key]) {
  // Resolve afresh on every access, including junction/symlink changes. Node's
  // native realpath avoids the repeated JavaScript ancestor walk on Windows;
  // this changes no protected-path checks and keeps the portable fallback.
  // Both functions are captured at load, before the patches below wrap fs.realpathSync. A native error other than
  // ENOENT/ENOTDIR (EPERM/EACCES on a TEMP ancestor that is not listable, EISDIR/EINVAL on a device or UNC path)
  // is retried once with the JS implementation, which resolves with lstat/readlink and so does not need to open
  // every ancestor; only when that also fails does the error propagate, so the guard still fails closed. Nothing is
  // cached: a result for a path that does not exist yet could go stale when another process creates it.
  const nativeRealpath = fs.realpathSync.native, jsRealpath = fs.realpathSync;
  const original = {
    realpathSync(p) {
      if (typeof nativeRealpath !== 'function') return jsRealpath.call(fs, p);
      try { return nativeRealpath.call(fs, p); } catch (e) {
        if (e && (e.code === 'ENOENT' || e.code === 'ENOTDIR')) throw e;
        return jsRealpath.call(fs, p);
      }
    },
  };
  const inherited = process.env.EVOKORE_TEST_PROTECTED_RUNTIME_ROOTS;
  const roots = inherited ? JSON.parse(inherited) : [
    path.join(process.env.HOME || process.env.USERPROFILE || os.homedir(), '.evokore'),
    // HOME may already be redirected by the CI launcher. Protect the actual
    // current user's default runtime directory as well, without reading bytes.
    path.join(os.userInfo().homedir, '.evokore'),
  ];
  if (!Array.isArray(roots) || !roots.length || roots.some(p => typeof p !== 'string' || !path.isAbsolute(p))) {
    throw new Error('Invalid test protected runtime roots');
  }
  if (process.env.EVOKORE_VITEST_OPERATOR_RUNTIME_HOME) roots.push(path.resolve(process.env.EVOKORE_VITEST_OPERATOR_RUNTIME_HOME));
  const violations = [];
  const descriptors = new Map();
  function canonical(input) {
    let p = input;
    if (p instanceof URL) p = fileURLToPath(p);
    if (Buffer.isBuffer(p)) p = p.toString();
    if (typeof p !== 'string') return undefined;
    p = path.resolve(p);
    const tail = [];
    let cursor = p;
    for (;;) {
      try { return path.resolve(original.realpathSync(cursor), ...tail); }
      catch (e) {
        if (e.code !== 'ENOENT' && e.code !== 'ENOTDIR') throw e;
        const parent = path.dirname(cursor);
        if (parent === cursor) return p;
        tail.unshift(path.basename(cursor)); cursor = parent;
      }
    }
  }
  const protectedRoots = [...new Set(roots.map(canonical))];
  process.env.EVOKORE_TEST_PROTECTED_RUNTIME_ROOTS = JSON.stringify(protectedRoots);
  function check(input, operation) {
    const target = typeof input === 'number' ? descriptors.get(input) : canonical(input);
    if (!target) return;
    for (const root of protectedRoots) {
      const relative = path.relative(root, target);
      if (relative === '' || (!path.isAbsolute(relative) && relative !== '..' && !relative.startsWith('..' + path.sep))) {
        const error = new Error(`Test runtime-home guard blocked ${operation} under protected runtime home`);
        error.code = 'EVOKORE_TEST_REAL_HOME_ACCESS';
        violations.push({ operation, path: target });
        throw error;
      }
    }
  }
  const single = ['access','appendFile','chmod','chown','exists','lchmod','lchown','lstat','lutimes','mkdir','mkdtemp','open','opendir','readFile','readdir','readlink','realpath','rm','rmdir','stat','truncate','unlink','utimes','watch','watchFile','unwatchFile','writeFile','createReadStream','createWriteStream','openAsBlob','statfs'];
  const double = ['copyFile','cp','link','rename'];
  function patch(api, names, promise) {
    for (const name of names) {
      if (typeof api[name] !== 'function') continue;
      const fn = api[name];
      const indices = double.some(n => name === n || name === n+'Sync') ? [0,1] : name === 'symlink' || name === 'symlinkSync' ? [1] : [0];
      const invoke = function(...args) {
        for (const index of indices) check(args[index], name);
        if (name === 'openSync') {
          const fd = fn.apply(this,args); descriptors.set(fd,canonical(args[0])); return fd;
        }
        if (name === 'open' && !promise && typeof args.at(-1) === 'function') {
          const callback=args.at(-1), filename=canonical(args[0]);
          args[args.length-1]=function(error,fd){ if(!error) descriptors.set(fd,filename); return callback.apply(this,arguments); };
        }
        return fn.apply(this,args);
      };
      api[name] = (promise || name === 'openAsBlob') ? async function(...args){
        const result = await invoke.apply(this,args);
        if (name === 'open') {
          const filename = canonical(args[0]);
          descriptors.set(result.fd, filename);
          for (const method of ['appendFile','chmod','chown','datasync','read','readFile','readv','stat','sync','truncate','utimes','write','writeFile','writev','createReadStream','createWriteStream']) {
            if (typeof result[method] !== 'function') continue;
            const originalMethod = result[method];
            result[method] = function(...parameters){check(filename,'FileHandle.'+method);return originalMethod.apply(this,parameters);};
          }
          const close=result.close, fd=result.fd;
          result.close=function(...parameters){descriptors.delete(fd);return close.apply(this,parameters);};
        }
        return result;
      } : invoke;
      if (promise && name === 'watch') {
        api[name] = async function* (...args) {
          for (const index of indices) check(args[index],name);
          yield* fn.apply(this,args);
        };
      }
      // Preserve promisify metadata and its custom implementations. A copied
      // custom function must also check paths rather than bypass the wrapper.
      for (const property of Reflect.ownKeys(fn)) {
        if (['length','name','prototype','arguments','caller','native'].includes(property)) continue;
        const descriptor = Object.getOwnPropertyDescriptor(fn,property);
        if (typeof descriptor.value === 'function') {
          const custom=descriptor.value;
          descriptor.value=async function(...args){
            for(const index of indices) check(args[index],name+'.custom');
            return custom.apply(this,args);
          };
        }
        Object.defineProperty(api[name],property,descriptor);
      }
      if (typeof fn.native === 'function') {
        api[name].native = function(...args){
          for (const index of indices) check(args[index], name+'.native');
          return fn.native.apply(this,args);
        };
      }
    }
  }
  patch(fs, [...single,...double,'symlink', ...[...single,...double,'symlink'].map(n=>n+'Sync')],false);
  patch(fs, ['read','readv','write','writev','fchmod','fchown','fstat','fsync','fdatasync','ftruncate','futimes',...['read','readv','write','writev','fchmod','fchown','fstat','fsync','fdatasync','ftruncate','futimes'].map(n=>n+'Sync')],false);
  patch(fs.promises,[...single,...double,'symlink'],true);
  function checkGlob(patterns, options) {
    const cwd = options && options.cwd ? canonical(options.cwd) : process.cwd();
    for (const pattern of Array.isArray(patterns) ? patterns : [patterns]) {
      if (typeof pattern !== 'string') continue;
      const prefix = pattern.split(/[?*[{]/,1)[0];
      const candidate = canonical(path.resolve(cwd,prefix));
      check(candidate,'glob');
      for (const root of protectedRoots) {
        const relative = path.relative(candidate,root);
        if (relative === '' || (!path.isAbsolute(relative) && relative !== '..' && !relative.startsWith('..'+path.sep))) {
          // A broad traversal may inspect protected descendants before yielding.
          check(root,'glob traversal');
        }
      }
    }
  }
  for(const name of ['glob','globSync']) {
    if(typeof fs[name] === 'function') {
      const originalGlob=fs[name];
      fs[name]=function(patterns,options,...args){checkGlob(patterns,options);return originalGlob.call(this,patterns,options,...args);};
    }
  }
  if(typeof fs.promises.glob === 'function') {
    const originalGlob=fs.promises.glob;
    fs.promises.glob=async function* (patterns,options){checkGlob(patterns,options);yield* originalGlob.call(this,patterns,options);};
  }
  for(const name of ['close','closeSync']) {
    const fn=fs[name]; fs[name]=function(fd,...args){descriptors.delete(fd);return fn.call(this,fd,...args);};
  }
  globalThis[key]={roots:protectedRoots,violations,check};
  // Descendant Node processes that inherit the environment receive the same guard.
  const preload = '--require=' + JSON.stringify(__filename);
  if (!(process.env.NODE_OPTIONS || '').includes(__filename)) process.env.NODE_OPTIONS = [process.env.NODE_OPTIONS,preload].filter(Boolean).join(' ');
  process.on('exit',()=>{if(violations.length) process.exitCode=1;});
  syncBuiltinESMExports();
}
module.exports=globalThis[key];
