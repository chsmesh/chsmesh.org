---
title: "Heltec LoRa 32 V3"
description: "The most popular budget Meshtastic device. Compact, affordable, and well-supported by the community."
category: devices
order: 1
featured: true
priceRange: "$18-25"
links:
  - label: "Amazon"
    url: "https://www.amazon.com/dp/B0BK7XQCPL"
    type: purchase
  - label: "AliExpress"
    url: "https://www.aliexpress.com/item/1005005967763162.html"
    type: purchase
  - label: "Documentation"
    url: "https://meshtastic.org/docs/hardware/devices/heltec-automation/lora32/"
    type: docs
pros:
  - Lowest cost entry point
  - Built-in OLED screen
  - USB-C
  - Compact form factor
  - Excellent community support
cons:
  - No built-in GPS
  - No battery or battery holder included, only a small battery connector
  - Power-hungry ESP32 chip, so about a day on a small battery
  - May not charge a battery through a USB-C to USB-C cable; use USB-A to USB-C
  - Stock antenna is mediocre
---

The Heltec V3 is the cheapest way to try Meshtastic. It's inexpensive enough to experiment with and capable enough for daily use. It is built on an ESP32 chip, which uses a lot of power, so it is not the best choice for a radio that has to run for days in a power outage.

## What's Included

- Heltec LoRa 32 V3 board
- Basic 915 MHz antenna
- (Sometimes) USB cable

## What You'll Want to Add

- Better antenna. The board has a small U.FL socket, so a screw-on antenna also needs a U.FL to SMA adapter cable. See [Choosing and Fitting an Antenna](/guides/antennas/)
- Case or enclosure
- A lithium battery with a matching plug, or a USB power bank

The board has a small two-pin battery connector (Heltec calls it SH1.25-2) and no holder. Check the polarity before plugging a battery in: compare the red and black wires with the `+` and `-` markings on the board. Battery plugs are not standardized, and a reversed battery can destroy the board.

Meshtastic's documentation warns that this board may not charge a connected battery through a USB-C to USB-C cable. Use a USB-A to USB-C cable.

## Charleston Performance

Range here depends far more on where the radio sits than on which board you bought. Near a window or upstairs it will hear much more than on a ground-floor desk. [Lowcountry Coverage and Node Placement](/guides/lowcountry-coverage/) explains why, and what to expect.
