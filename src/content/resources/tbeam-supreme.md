---
title: "LilyGo T-Beam Supreme"
description: "Built-in GPS, a screen and a holder for a swappable 18650 battery. Good for tracking and outdoor use."
category: devices
order: 2
featured: true
priceRange: "$45-55"
links:
  - label: "Amazon"
    url: "https://www.amazon.com/dp/B0D3MKVMFQ"
    type: purchase
  - label: "AliExpress"
    url: "https://www.aliexpress.com/item/1005006435808726.html"
    type: purchase
  - label: "Documentation"
    url: "https://meshtastic.org/docs/hardware/devices/lilygo/tbeam/"
    type: docs
pros:
  - Built-in GPS
  - 18650 battery holder, so you can swap in a charged spare
  - Built-in OLED screen
  - Well-documented
cons:
  - Larger form factor
  - More expensive
  - 18650 battery sold separately, and the holder only fits unprotected flat-top cells
  - Power-hungry ESP32 chip, so roughly a day per battery
---

The T-Beam Supreme is the one to choose when you need GPS tracking. Its 18650 battery is easy to swap, so you can carry charged spares for a longer trip.

## What's included

- LilyGo T-Beam Supreme board
- Basic 915 MHz antenna
- 18650 battery holder (battery not included)

## Recommended additions

- 18650 battery (Samsung 30Q or similar, 3,000 mAh or more). Buy an **unprotected, flat-top** cell: the holder only fits those. Protected and button-top cells are longer and usually do not fit.
- Better antenna for improved range. See [Choosing and Fitting an Antenna](/guides/antennas/)
- Protective case

## GPS features

The built-in GPS allows:
- Location sharing with your group
- Breadcrumb tracking on hikes
- Asset tracking for vehicles or gear
- Waypoint marking

## Battery life

The T-Beam is built on an ESP32 chip, which uses a lot of power for a small radio. Plan on roughly a day from one 3,000 mAh 18650 cell, and carry charged spares for anything longer.

Do not turn on Power Saving to stretch it on a radio you use with your phone. That setting switches off Bluetooth and the screen, and the app cannot connect until you press the radio's button.
