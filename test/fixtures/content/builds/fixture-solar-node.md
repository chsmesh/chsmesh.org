---
title: 'Fixture: Solar Node & "Mast"'
builder: Fixture Builder
description: A test-only build with two photos and every optional field filled in <not markup>.
date: 2026-06-01
featured: true
photos:
  - image: ../../assets/builds/fixture-solar-node-1.jpg
    alt: A drawn box with a "lens" on a green background
  - image: ../../assets/builds/fixture-solar-node-2.png
    alt: A green rectangle on a grey background
hardware:
  - name: Heltec board
    resource: heltec-v3
  - name: seeed sensecap T1000-E
  - name: Two 18650 cells
area: Fixture Island
nodeName: FIXT-Solar
mapLink: https://example.com/map?node=fixture&zoom=12
---

## Build notes

Sealed with a gasket. This entry exists only for `npm run test:fixtures`.
