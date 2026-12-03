---
title: "LilyGo T-Echo"
description: "A pocket radio with a case, battery, GPS and a sunlight-readable screen. Its low-power chip makes it our pick for a storm kit."
category: devices
order: 4
priceRange: "About $45"
links:
  - label: "LilyGo Store"
    url: "https://lilygo.cc/products/t-echo-lilygo"
    type: purchase
  - label: "Documentation"
    url: "https://meshtastic.org/docs/hardware/devices/lilygo/techo/"
    type: docs
pros:
  - Low-power nRF52840 chip, so it runs for days where an ESP32 board runs for one
  - Comes with a case and an 850 mAh battery
  - Built-in GPS
  - E-paper screen that is easy to read in sunlight
  - Firmware updates by dragging a file onto it, with no drivers
cons:
  - Sold in regional versions, so order the 915 MHz one
  - Antenna plugs into a small U.FL socket inside the case, so swapping it is fiddly
  - No Wi-Fi, so it cannot be an MQTT gateway by itself
  - Often out of stock at LilyGo
---

The T-Echo is a finished handheld: you do not add a case, a battery or a screen. It is built on the nRF52840 chip with an SX1262 LoRa radio, the same low-power pairing as the RAK WisBlock, so it suits a radio that has to keep going through a multi-day power outage.

## Check before you order

LilyGo sells the T-Echo for several frequency bands. Choose **915 MHz** for use in the US. The versions marked BME280 add a temperature, humidity and pressure sensor, which you do not need for messaging.

## Updating the firmware

Double-press the reset button and the T-Echo shows up on your computer as a USB drive. Copy the firmware file onto it and it restarts on the new version. [Flashing Meshtastic Firmware](/guides/flashing-firmware/) has the steps.

## The larger T-Echo Plus

LilyGo also sells a T-Echo Plus with a 2,400 mAh battery, which Meshtastic supports too. It costs more and we have not listed it separately.
