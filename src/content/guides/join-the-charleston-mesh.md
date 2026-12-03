---
title: "Join the Charleston Mesh"
description: "Step 4 of 5. From a radio in a box to seeing local nodes in about ten minutes, with the settings the Charleston-area mesh actually uses."
difficulty: beginner
category: getting-started
order: 4
readingTime: 5
prerequisites:
  - A Meshtastic radio with its antenna attached and firmware installed
  - The Meshtastic app on your phone
lastUpdated: 2026-12-02
handbook: true
meshSettings: true
---

## Overview

This is the short version. The settings card above has every setting the local mesh uses; the steps below put them on your radio and check that it worked. If your radio does not have Meshtastic on it yet, start with [Flashing Meshtastic Firmware](/guides/flashing-firmware/). For what each setting means, see [Settings Explained](/guides/initial-setup/).

**Attach the antenna before you power the radio on.** Transmitting without one can damage the radio chip.

## 1. Pair your phone

1. Turn on Bluetooth and power on the radio.
2. Open the Meshtastic app and connect to the device named `Meshtastic_XXXX`.
3. Enter the PIN shown on the radio's screen. Radios without a screen use `123456`.

## 2. Load the settings

On a new radio, the quickest way is the QR code in the settings card above. Scan it with your phone's camera, or open the card's link if you are reading this on the phone itself, then accept the import. That sets the region and preset and leaves you on the public channel.

To do it by hand instead:

1. Open the LoRa settings and set **Region** to the one in the card. The radio restarts.
2. On the same screen, check that the preset matches the card. Radios set up on the newest firmware may start on a different preset, and a radio on another preset hears nobody here.
3. Open **Channels** and leave the primary channel as it came: no name, default key. Do not rename it. A renamed primary channel is a different channel, and your radio drops off the public mesh.

## 3. Name your node

In the **User** settings, set a long name people will recognize and a short name of up to four characters. Many people here put their neighborhood in the long name, such as "Sam - West Ashley". Leave out anything you would not write on a postcard.

## 4. Keep the newcomer defaults

- **Role: Client.** This is the default and the right choice for a radio you carry, keep on a desk or put in a window. Do not pick Router because it sounds helpful: a router in an ordinary spot talks over better-placed nodes and makes the mesh worse for everyone nearby. [Lowcountry Coverage and Node Placement](/guides/lowcountry-coverage/) explains when another role is right.
- **Hop limit: leave it alone.** The default is the value in the card. Raising it does not make your messages go further here; it adds traffic.
- **Position: your choice.** Sharing a position puts your node on the [status map](/status/). How precise the shared location is depends on a setting on the primary channel. A new radio starts on a coarse one, a couple of miles, but do not assume: open the primary channel's settings and look. Choose a coarse setting for a radio that stays at home, or turn position off there.

## 5. Check that it worked

1. Open the **Nodes** tab. Your own node is listed first. Others appear as your radio hears them. That can take a while, because nodes only announce themselves every so often: expect the first ones within 15 to 30 minutes, and give it an hour before deciding something is wrong.
2. Open the LongFast channel and send a short hello, such as "Hello from James Island". The app marks the message as delivered to the mesh when another node repeats it. That shows a node heard you, not that a person read it.
3. Look yourself up on the [Network Status](/status/) page. You appear there once one of the mesh's gateways has heard you.

Keep test messages few. Everyone on the channel shares the same slice of airtime.

## Nothing showing up?

- **Check the region and preset first.** An unset region is the most common cause, and a radio with no region does not transmit at all.
- **Get near a window, upstairs, or outside.** This is flat country with a lot of trees, so height and a clear view matter more than anything else. A radio on a ground-floor desk may hear nothing while the same radio on a second-floor windowsill hears a dozen nodes.
- **Look at the map.** The [status page](/status/) shows where nodes are heard, and [Help Wanted: Relay Sites](/relay-sites/) lists the areas with thin coverage. If you live in one of them, you may simply be out of range for now.
- **Check the antenna.** It should be finger-tight, and it should be a 915 MHz antenna.
- **Ask.** Post in the [CHS Mesh Discord](https://discord.gg/8Btn3fck2U) with your neighborhood and what you see. Someone nearby can usually tell you what to expect.

## More channels

LongFast is the public channel: anyone with a radio can read it, so treat it like a room full of strangers. For family or a group of friends, add a private secondary channel with its own key and share it by QR code in person. Keep LongFast as the primary so you stay on the public mesh. [Set Up a Private Channel](/guides/private-channels/) has the steps. The community also keeps a chat channel of its own; ask in the [Discord](https://discord.gg/8Btn3fck2U) for its settings.

## Next steps

- [Settings Explained](/guides/initial-setup/) covers what each setting does, and the ones this guide skips.
- [Lowcountry Coverage and Node Placement](/guides/lowcountry-coverage/) is about getting more range out of the radio you have.
- [Hurricane Season Preparedness](/guides/hurricane-preparedness/) covers getting ready before a storm, which is the reason many of us built this network.
- [Using the Mesh Day to Day](/guides/using-the-mesh/) covers which channel to use for what and what the delivery marks mean.
- Say hello in the [CHS Mesh Discord](https://discord.gg/8Btn3fck2U). Meetups are announced there first.
