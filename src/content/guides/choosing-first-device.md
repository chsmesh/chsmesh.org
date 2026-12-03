---
title: "Choosing Your First Device"
description: "Step 2 of 5. A guide to selecting the right Meshtastic hardware for beginners - comparing popular options and what to look for."
difficulty: beginner
category: getting-started
order: 2
readingTime: 8
lastUpdated: 2026-12-02
---

## Overview

Choosing your first Meshtastic device can be overwhelming. This guide breaks down the options and helps you pick the right one for your needs.

## Quick Recommendations

**Just want an answer?** It depends on what the radio is for.

| What you want | Recommendation | Why |
|---|---|---|
| The cheapest way to try it | Heltec V3 | Costs the least and has a screen. Runs about a day on a small battery. |
| A radio for the storm kit | LilyGo T-Echo | Low-power chip, so it runs for days. Comes with a case, a battery, a screen and GPS. |
| GPS tracking with swappable batteries | LilyGo T-Beam Supreme | Built-in GPS and a holder for an 18650 cell you can swap for a charged spare. |
| A solar or permanent relay | RAK WisBlock | Low-power chip and a solar charging input on the board. |

We do not list prices here because they change often. Price ranges and links for the devices we list are on the [Resources](/resources/) page.

## Key Considerations

### 1. Battery life and the chip inside

This matters more than anything else on the box. Meshtastic radios are built on one of two families of chip:

- **ESP32** boards (Heltec V3, T-Beam Supreme) are cheap and common, but power-hungry. Expect roughly a day from a single 18650 cell, and less from a smaller battery.
- **nRF52** boards (T-Echo, RAK WisBlock) use a fraction of the power. The same battery lasts several times longer.

If the radio is for power outages, or will run on solar, choose an nRF52 board. If you want to try Meshtastic for the least money and will keep the radio near a charger, an ESP32 board is fine. [Hurricane Season Preparedness](/guides/hurricane-preparedness/#power-for-a-multi-day-outage) has rough runtime figures for both.

### 2. Built-in GPS

Some devices have GPS built in, others don't:

- **With GPS**: LilyGo T-Beam Supreme, LilyGo T-Echo
- **GPS as an add-on**: RAK WisBlock (with a GPS module)
- **Without GPS**: Heltec V3

If you want the radio to share its own location, get a device with GPS. Without one, the app can share your phone's location while it is connected. If you just want messaging from a fixed location, you can skip GPS.

### 3. Screen

Having a screen lets you:
- See messages without your phone
- Check battery status
- View node information

The Heltec V3 and T-Beam Supreme have small OLED screens. The T-Echo has an e-paper screen that is easy to read in sunlight. The basic RAK WisBlock kit has no screen.

### 4. Battery

- **Heltec V3**: No battery and no battery holder. It has a small two-pin battery connector on the board, so you add your own lithium battery or run it from a USB power bank.
- **T-Beam Supreme**: Holder for one 18650 cell. Easy to swap, but the cell is sold separately.
- **T-Echo**: Comes with a battery inside the case.
- **RAK WisBlock**: Battery connector on the board. You add your own battery.

**Check the polarity before you plug in any battery.** Battery plugs are not standardized, and many batteries are wired the opposite way round to what the board expects. Compare the red and black wires with the `+` and `-` markings on the board. A reversed battery can destroy the board at once.

### 5. Case/Enclosure

Consider whether you want:
- A bare board (cheapest, most hackable)
- A basic case (protects the device)
- A weatherproof enclosure (for outdoor installation)

## Popular Devices Compared

### Heltec LoRa 32 V3

**Best for**: Trying Meshtastic for the least money

**Pros**:
- Inexpensive
- Compact size
- Built-in screen
- USB-C
- Good community support

**Cons**:
- No GPS
- No battery included, and no holder for one
- ESP32 chip, so about a day on a small battery
- May not charge a connected battery through a USB-C to USB-C cable. Use a USB-A to USB-C cable instead.

### LilyGo T-Beam Supreme

**Best for**: GPS tracking, swappable batteries

**Pros**:
- Built-in GPS
- 18650 battery holder, so you can swap in a charged spare
- Built-in screen
- USB-C charging
- Well-documented

**Cons**:
- Larger than the Heltec V3
- More expensive
- 18650 cell sold separately. The holder only fits **unprotected, flat-top** cells; protected and button-top cells are longer and usually do not fit.
- ESP32 chip: roughly a day per 18650, so carry spares

### LilyGo T-Echo

**Best for**: All-day carry, the storm kit, a pocketable messenger

**Pros**:
- nRF52 chip, with much lower power draw than an ESP32
- Built-in GPS
- E-paper screen, readable in sunlight
- Comes with a case and a battery

**Cons**:
- Costs more than a Heltec V3

### RAK WisBlock

**Best for**: Solar relays, custom builds

**Pros**:
- Modular design
- nRF52 chip, with low power use
- Solar charging input on the base board
- Add GPS or sensors later

**Cons**:
- No screen, case or battery in the basic kit
- Some assembly needed
- Steeper learning curve

[Building a Solar Relay Node](/guides/solar-relay-build/) uses this board.

### A note on the B&Q Station G2

Older posts and videos recommend the Station G2 for rooftop relays. It has been discontinued. Meshtastic still supports it, but it is no longer sold new. If you are offered a used one, know what it is: a high-power radio with no battery, which needs a USB-C Power Delivery charger or an external 9 to 19 V supply. GPS is an optional add-on. Ask in the [Discord](https://discord.gg/8Btn3fck2U) before buying one for a relay.

## Where to Buy

### Amazon (Fast Shipping)
- Heltec V3
- LilyGo T-Beam
- Various accessories

### AliExpress (Budget Option)
- Often cheaper
- 2-4 week shipping

### Specialty Retailers
- Rokland (US-based, antenna specialists)
- RAK Store (WisBlock ecosystem)

## Our Charleston Recommendation

Two things about Charleston shape our advice:

1. **Flat, wooded ground** - No radio you can buy fixes a bad spot. Buy something modest and spend the effort on getting it near a window or up high. [Lowcountry Coverage and Node Placement](/guides/lowcountry-coverage/) explains why.
2. **Hurricanes** - A radio for the storm kit has to run for days without wall power. That favors an nRF52 device such as the **T-Echo**, or any radio with a large USB power bank.

If you mostly want to try the mesh and learn, the **Heltec V3** is the cheapest way in. If the radio is for storm season, choose the **T-Echo** or another nRF52 device. Either way, people in the group use these devices, so help is available.

If you are thinking about a rooftop or other fixed relay, talk to the group first and read [Building a Solar Relay Node](/guides/solar-relay-build/).

## What Else You'll Need

Regardless of device, plan to get:

1. **Better antenna** - The included antennas are often mediocre. An inexpensive replacement helps a little, but where the radio sits matters far more.
2. **Case** (if not included) - 3D printed or purchased
3. **Power solution** - USB power bank, battery, or wall adapter

## Next Steps

Once you've chosen your device:

1. Order it (Amazon for speed, AliExpress for savings)
2. While waiting, join our [Discord](https://discord.gg/8Btn3fck2U) and introduce yourself
3. Read the [Flashing Firmware](/guides/flashing-firmware/) guide
4. Stuck on setup? Ask in the [Discord](https://discord.gg/8Btn3fck2U). Someone nearby can usually help, sometimes in person
