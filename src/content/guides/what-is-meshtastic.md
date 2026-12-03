---
title: "What is Meshtastic?"
description: "Step 1 of 5. An introduction to Meshtastic - what it is, how it works, and why it matters for off-grid communication."
difficulty: beginner
category: getting-started
order: 1
readingTime: 5
lastUpdated: 2026-12-02
handbook: true
---

## Overview

Meshtastic is an open-source project that turns affordable LoRa (Long Range) radio modules into a mesh network for text messaging, GPS location sharing, and sensor data transmission—all without any internet or cellular connection.

## How It Works

### The Basics

1. **LoRa Radio**: Each Meshtastic device contains a LoRa radio that can transmit and receive on the 915 MHz ISM band (in the US)
2. **Mesh Networking**: Messages automatically hop between nodes to extend range
3. **Smartphone App**: You interact with your node via Bluetooth using the Meshtastic app
4. **Encryption**: Direct messages and private channels are encrypted. The public channel uses a key everyone has, so treat it as public.

### Message Flow

When you send a message:
1. Your phone sends it via Bluetooth to your node
2. Your node broadcasts it over LoRa
3. Other nodes in range receive and rebroadcast it
4. The message hops through the network until it reaches the destination

## Why Meshtastic?

### Emergency Preparedness

Charleston faces hurricanes regularly. Meshtastic does not depend on cell towers or the internet, so it can still pass messages when both are down. It does depend on relays and other people's radios staying up, delivery is not guaranteed, and it is not a substitute for 911.

- Needs no cell towers and no internet
- Low power: runs a day to a week on a phone power bank, depending on the radio
- Simple to use once set up

[Hurricane Season Preparedness](/guides/hurricane-preparedness/) covers what the mesh can and cannot do after a storm.

### Outdoor Activities

Perfect for:
- Hiking and camping
- Kayaking and boating
- Group events and festivals
- Any situation where cell coverage is spotty

### Privacy

- No account, no carrier, no central server.
- The public channel is readable by anyone with a radio.
- Your node name, and your position if you share it, appear on public maps, including our [Network Status](/status/) page.
- Private channels use a key only you hand out.

### Community Building

Meshtastic creates a shared resource. Every node you add improves coverage for everyone. It's infrastructure owned by the community, for the community.

## What You Can Do

- **Text Messaging**: Send messages to individuals or groups
- **Location Sharing**: Share GPS coordinates with your group
- **Telemetry**: Monitor battery levels, temperature, humidity
- **Alerts**: Set up emergency alerts or waypoints

## Limitations

Be realistic about what Meshtastic can and can't do:

- ✅ Short text messages (a couple hundred characters at most)
- ✅ GPS locations
- ✅ Basic sensor data
- ❌ Voice calls
- ❌ Images or files
- ❌ High-speed data

Think of it as a resilient, long-range pager network.

## Next Steps

Ready to get started? Here's your path:

1. **[Choose Your First Device](/guides/choosing-first-device/)** - Pick a radio that fits your needs
2. **[Flash the Firmware](/guides/flashing-firmware/)** - Put the latest Meshtastic software on it
3. **[Join the Charleston Mesh](/guides/join-the-charleston-mesh/)** - Load the local settings and check that you are heard
4. **[Settings Explained](/guides/initial-setup/)** - What each setting does, once you are on the air

Questions along the way? Ask in the [CHS Mesh Discord](https://discord.gg/8Btn3fck2U).
