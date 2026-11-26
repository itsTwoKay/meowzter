The app's script, in parts. They're joined in name order and served as one module at `/app.js`
(so a `const` in one part is visible to the parts after it, as if it were one file). Adding a part:
give it a name that sorts where it belongs and add it to the `JS` list in `src/server.rs`.

Check the syntax after a change: `cat web/js/*.js > /tmp/app.mjs && node --check /tmp/app.mjs`.
