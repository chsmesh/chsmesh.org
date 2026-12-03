---
title: "Seeed SenseCAP T1000-E"
description: "A credit-card-sized tracker with GPS and a low-power chip. The simplest radio to hand to a family member."
category: devices
order: 5
priceRange: "About $40"
links:
  - label: "Seeed Studio"
    url: "https://www.seeedstudio.com/SenseCAP-Card-Tracker-T1000-E-for-Meshtastic-p-5913.html"
    type: purchase
  - label: "Documentation"
    url: "https://meshtastic.org/docs/hardware/devices/seeed-studio/sensecap/card-tracker/"
    type: docs
pros:
  - The size of a credit card and 32 g, so it actually gets carried
  - Low-power nRF52840 chip with a 700 mAh battery
  - Built-in GPS
  - Sealed case rated IP65
  - One version covers every region; you set US in the app
cons:
  - No screen, so you need the phone app to read or send anything
  - Internal antenna that cannot be changed
  - Charges through its own magnetic cable; lose it and you cannot charge
  - Only install T1000-E firmware; Seeed warns that anything else can freeze it
---

The T1000-E is a sealed card with one button, a light and a buzzer. There is nothing to assemble. It is a good second radio for someone who will not fuss with it: charge it, pair it with their phone, and put it in a bag.

## What to expect

Everything goes through the phone app, since there is no screen. The antenna is inside the card, so placement matters even more than usual: it hears far more on a windowsill or in a jacket pocket outdoors than at the bottom of a bag. Seeed's own figures for battery life vary from "up to 2 days" to "several days" depending on settings, so test yours before you rely on it.

## Buying and charging

Buy the one sold as **T1000-E for Meshtastic**. Seeed makes look-alike cards for other networks. Use an ordinary USB port with the magnetic cable in the box: Seeed says not to use a fast charger.

## Updating the firmware

Use the [Meshtastic Web Flasher](https://flasher.meshtastic.org) and pick the T1000-E. Seeed warns against flashing any other device's firmware and against updating over Bluetooth, either of which can leave the card unusable.
