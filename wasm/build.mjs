#!/usr/bin/env node
/**
 * Our PlaneGCS build: rebuilds @salusoft89/planegcs 1.1.7's emscripten module with two link flags changed and writes
 * planegcs.js + planegcs.wasm beside this file. Every place that solves a sketch loads these two in place of the npm
 * package's: the workbench (packages/appkit/workbench/apps.json `copy`), the page kernel and the kernel Worker (their
 * bundlers), and Node (../src/node.ts, so the 3D design service and every test). Everything else (dist/index.js, the
 * GcsWrapper, the sketch index) is the npm package's.
 *
 * -sDYNAMIC_EXECUTION=0: the npm build's embind glue crafts every C++ method invoker with `new Function(...)` (its
 * craftInvokerFunction), so under a CSP without 'unsafe-eval' `init_planegcs_module()` throws EvalError. This flag
 * makes embind use closures instead, so neither the local host nor the hosted site needs 'unsafe-eval'.
 *
 * -sALLOW_MEMORY_GROWTH=1 -sMAXIMUM_MEMORY=2GB: the npm build's heap is a fixed 16 MiB (5 MiB of it the stack).
 * FreeCAD's solver is dense: DogLeg holds two csize x xsize Jacobians and LU-factors one, and the diagnosis (the
 * degrees of freedom, the conflicting and redundant constraints) makes a third and QR-factors it, all on that heap. So
 * one sketch of about 100 arcs aborted with Aborted(OOM) (a corrugated sheet of 170, bunker 2026-11-04). The heap now
 * starts at 16 MiB and grows to the maximum; the per-sketch figures are in docs/geometry-conformance.md § sketch size.
 *
 * The wasm is the same C++ (FreeCAD's planegcs at upstream commit 5fd4468, the 1.1.7 release).
 *
 * Checked 2026-09-28: the upstream vitest suite (57 tests) passes against this build; under
 * `node --disallow-code-generation-from-strings` the npm build throws EvalError and this one solves.
 * Regression: tests/workbench/deploy.test.mjs.
 *
 * Reproduce (no docker needed):
 *   git clone https://github.com/Salusoft89/planegcs && git -C planegcs checkout 5fd4468
 *   emsdk install 3.1.45 && emsdk activate 3.1.45 && source emsdk_env.sh      # upstream's Dockerfile pins 3.1.45
 *   Eigen 3.4.0 and Boost 1.74 headers (upstream's image: Ubuntu's libeigen3-dev, libboost-*-dev)
 *   (cd planegcs && npm ci && cd build-bindings && ./process_all.sh)            # writes planegcs/bindings.cpp;
 *                                                                               # tree-sitter 0.20 builds on Node ≤ 22
 *   On Linux aarch64 emsdk's closure compiler runs on Java: put a JDK 11 or later first on PATH (Temurin 17 works).
 *   node packages/kernels/gcs-core/wasm/build.mjs --src planegcs --boost <boost_1_74_0> --eigen <eigen-3.4.0>
 *
 * License: planegcs is LGPL-2.1-or-later (FreeCAD's solver); the source is upstream at 5fd4468 and the only change is
 * the CMake edit below (include paths + the link flags).
 */
import { execFileSync } from 'node:child_process';
import { readFile, writeFile, copyFile, stat } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const here = path.dirname(fileURLToPath(import.meta.url));
export const EMSCRIPTEN = '3.1.45';
export const UPSTREAM_COMMIT = '5fd4468';
/** The most the solver's heap grows to. */
export const MAXIMUM_MEMORY = '2GB';
/** The CMakeLists.txt edit (pure): our include paths instead of the docker image's, the two link flags. */
export function patchCmake(text) {
    const out = text
        .replace('set(Boost_INCLUDE_DIR "/inc")\nfind_package(Boost REQUIRED)\ninclude_directories(${Boost_INCLUDE_DIR})', 'include_directories(${BOOST_INC})')
        .replace('include_directories("/usr/include/eigen3")', 'include_directories(${EIGEN_INC})')
        .replace('-s STACK_SIZE=5MB"', `-s STACK_SIZE=5MB -s DYNAMIC_EXECUTION=0 -s ALLOW_MEMORY_GROWTH=1 -s MAXIMUM_MEMORY=${MAXIMUM_MEMORY}"`);
    if (!out.includes('DYNAMIC_EXECUTION=0') || !out.includes('ALLOW_MEMORY_GROWTH=1') || !out.includes('${BOOST_INC}') || !out.includes('${EIGEN_INC}'))
        throw Error('planegcs CMakeLists.txt is not the one this patch was written for (upstream 5fd4468)');
    return out;
}
/** True when emscripten glue builds functions from strings (what 'unsafe-eval' would be needed for). */
export const usesDynamicCode = js => /new Function\b|\bFunction\(|=\s*Function\s*[;,)]|\beval\(/.test(js.replace(/`[^`]*`/g, ''));
async function main() {
    const arg = name => { const i = process.argv.indexOf(`--${name}`); if (i < 0 || !process.argv[i + 1]) throw Error(`missing --${name}`); return path.resolve(process.argv[i + 1]); };
    const src = path.join(arg('src'), 'planegcs'), boost = arg('boost'), eigen = arg('eigen');
    const version = execFileSync('emcc', ['--version'], { encoding: 'utf8' });
    if (!version.includes(EMSCRIPTEN))
        throw Error(`emcc ${EMSCRIPTEN} expected (upstream's pin); got: ${version.split('\n')[0]}`);
    await stat(path.join(src, 'bindings.cpp')).catch(() => { throw Error('planegcs/bindings.cpp missing: run build-bindings/process_all.sh first'); });
    const cmake = path.join(src, 'CMakeLists.txt'), original = await readFile(cmake, 'utf8');
    await writeFile(cmake, patchCmake(original));
    try {
        execFileSync('emcmake', ['cmake', '.', '-DCMAKE_BUILD_TYPE=Release', `-DBOOST_INC=${boost}`, `-DEIGEN_INC=${eigen}`], { cwd: src, stdio: 'inherit' });
        execFileSync('emmake', ['make', '-j4'], { cwd: src, stdio: 'inherit' });
    }
    finally {
        await writeFile(cmake, original);
    }
    const js = await readFile(path.join(src, 'bin/planegcs.js'), 'utf8');
    if (usesDynamicCode(js))
        throw Error('the rebuilt glue still generates code from strings');
    await copyFile(path.join(src, 'bin/planegcs.js'), path.join(here, 'planegcs.js'));
    await copyFile(path.join(src, 'bin/planegcs.wasm'), path.join(here, 'planegcs.wasm'));
    console.log(`planegcs (emscripten ${EMSCRIPTEN}, DYNAMIC_EXECUTION=0, ALLOW_MEMORY_GROWTH=1 MAXIMUM_MEMORY=${MAXIMUM_MEMORY}) → ${path.relative(process.cwd(), here)}`);
}
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url))
    await main();
