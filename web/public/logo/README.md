# Logo assets

Drop Folionix logo files here. Files under `web/public/` are served from the
site root, so `wordmark-light.svg` in this folder is reachable at
`/logo/wordmark-light.svg`.

Reference it in components via the Next `Image` component or a plain path:

```tsx
import Image from "next/image";

<Image src="/logo/wordmark-light.svg" alt="Folionix" width={120} height={32} priority />
```

Files here:
- `wordmark-*.svg` — full logo (light, dark and transparent versions)
- `monogram-*.svg` — mark only, for tight spaces
- `appicon.svg` — app icon

The favicon is `web/app/icon.svg` (App Router convention).
