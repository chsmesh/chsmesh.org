---
title: "Meshtastic Web Flasher"
description: "The official tool for installing and updating Meshtastic firmware from your browser. Nothing to install."
category: firmware
order: 1
featured: true
links:
  - label: "Open the Web Flasher"
    url: "https://flasher.meshtastic.org"
    type: download
  - label: "Documentation"
    url: "https://meshtastic.org/docs/getting-started/flashing-firmware/"
    type: docs
pros:
  - Free and official
  - Picks the right firmware file once you choose your board
  - Can fully erase a radio that is misbehaving
cons:
  - ESP32 boards need Chrome or Edge; Firefox and Safari cannot talk to them
  - Needs a USB cable that carries data, not a charge-only one
---

Plug in the radio, open the flasher, choose your board and follow the prompts. Attach the antenna before the radio gets any power, USB included.

## Which version to choose

The flasher offers two kinds of release. Meshtastic recommends the latest **Beta** for most people; despite the name, that is the stable one. **Alpha** releases are for people who want to test new features. The Charleston mesh runs the Beta line. An Alpha can change the settings a new radio starts with (the 2.8 Alphas start US radios on a different modem preset), so stay on Beta unless you know why you want Alpha.

## ESP32 and nRF52 boards work differently

- **ESP32 boards** (Heltec V3, T-Beam) are written to directly from the browser, which is why they need Chrome or Edge.
- **nRF52 boards** (RAK WisBlock, T-Echo, T1000-E) show up as a USB drive. The flasher downloads the right file and you copy it onto the drive. No driver is needed.

## Erasing

Updating does not clear a radio's stored settings. If a radio behaves oddly after an update, the trash can icon next to the Flash button erases it completely, including its settings, keys and list of known nodes. You will have to set it up again afterwards.

[Flashing Meshtastic Firmware](/guides/flashing-firmware/) walks through the whole process.
