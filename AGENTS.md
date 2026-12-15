# Workspace Rules & Persistent Memory

## Git Workflow
- **Always commit and push after each logical step**: After completing and verifying each distinct task or fix, stage the relevant changes, create a concise, descriptive git commit, and push immediately to `origin main`.
- Keep commits focused and atomic (one logical change per commit).

## Development & Verification
- **Never run `npm run build`** while the user's `npm run dev` server is running (it mutates `.next/` and breaks live HMR/SSR chunks).
- Always run `npx tsc --noEmit` to verify TypeScript compilation before committing.
- Verify UI and playback changes live against the running dev server (`http://localhost:3000`).
