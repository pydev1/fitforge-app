#!/bin/sh
# Runs the training-scenario suite (tests/scenarios.test.js) in Node.
# The app's source is ES modules for React Native, so esbuild bundles it first.
# React, react-native and AsyncStorage are replaced with tiny stubs (only the
# pure logic and the reducer run), so it works without node_modules too.
set -e
cd "$(dirname "$0")/.."
OUT="${TMPDIR:-/tmp}/fitforge-tests"
mkdir -p "$OUT"
printf '%s\n' \
  "module.exports = { Appearance: { getColorScheme: () => 'light' }, StyleSheet: { create: s => s } };" \
  > "$OUT/rn-stub.js"
printf '%s\n' \
  "module.exports = { default: { getItem: async () => null, setItem: async () => {} } };" \
  > "$OUT/storage-stub.js"
mkdir -p "$OUT/react"
printf '%s\n' \
  "const noop = () => {};" \
  "module.exports = { createContext: () => ({ Provider: noop }), useContext: noop, useReducer: noop, useEffect: noop, jsx: noop, jsxs: noop, Fragment: 'Fragment' };" \
  > "$OUT/react/index.js"
cp "$OUT/react/index.js" "$OUT/react/jsx-runtime.js"
npx --yes esbuild@0.24.0 tests/scenarios.test.js --bundle --platform=node --loader:.js=jsx \
  --jsx=automatic --log-level=error --outfile="$OUT/scenarios.cjs" \
  --alias:react-native="$OUT/rn-stub.js" \
  --alias:react="$OUT/react" \
  --alias:@react-native-async-storage/async-storage="$OUT/storage-stub.js"
node "$OUT/scenarios.cjs"
