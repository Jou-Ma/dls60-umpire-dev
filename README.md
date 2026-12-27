# Electronic Cricket Toolkit — Development

This repository contains the **development deployment** of the Electronic Cricket Toolkit (ECT), a browser-based, offline-capable umpiring resource with DLS 6.0 calculations, interruption calculations and PowerPlay reference tables.

- Development site: https://jou-ma.github.io/dls60-umpire-dev/
- Development repository: https://github.com/Jou-Ma/dls60-umpire-dev
- Production site: https://jou-ma.github.io/dls60-umpire/
- Production repository: https://github.com/Jou-Ma/dls60-umpire

## Development environment

- The application is clearly identified as **DEVELOPMENT** and has its own release version/build number.
- Development and Production are separate deployments. Changes in this repository do not automatically update Production.
- Match data and records remain on the current browser/device. Private archive uploads are deliberately disabled in this deployment.
- The development service worker uses a development-specific cache name and only removes older development caches. It does not clear Production caches.
- The application shell is loaded cache-first from the installed offline copy. A newly deployed shell is obtained through the service-worker update process; a successful first installation still requires a network connection.
- Other same-origin requests make a network attempt with a 2.5-second timeout, then fall back to the last cached response when available.
- Use this deployment to test interface, workflow, reporting and offline behaviour before any separately approved Production promotion.

## Running the engine tests

The repository does not contain a `package.json`, so `npm test` is not configured. With Node.js installed, run the test script directly from the repository root:

```sh
node --experimental-default-type=module tests/run-tests.js
```

The test script runs the JavaScript engine/reference checks. It does not replace browser testing of the user interface, PDF reports, installation or service-worker/offline behaviour.

## Enable GitHub Pages

In this repository, open **Settings → Pages** and select **Deploy from a branch**, branch **main**, folder **/ (root)**, then Save.
