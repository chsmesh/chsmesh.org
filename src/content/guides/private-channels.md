---
title: "Set Up a Private Channel"
description: "Add a channel only your household or group can read, share it safely by QR code, and keep your radios on the public mesh while you do it."
difficulty: beginner
category: network
order: 0
readingTime: 8
prerequisites:
  - A Meshtastic radio already set up on the Charleston mesh
  - The Meshtastic app connected to that radio
lastUpdated: 2026-12-02
handbook: true
---

## Overview

LongFast, the public channel, uses a key that ships with every Meshtastic radio. Anyone can read it. A private channel is a second channel on the same radio with a key that only the people you choose have. Your family's messages still hop across the same Charleston mesh, but the relays carrying them cannot read them.

This takes about ten minutes per group, and it is best done in person, before you need it.

## How channels work

A radio holds up to eight channels. One is the **primary**; the rest are **secondary**.

- The primary channel decides which frequency the radio uses. Here that is the default LongFast channel, and it must stay that way.
- Secondary channels share the primary's radio settings and carry their own name and key.
- Two radios are on the same channel when the **name and the key both match**. The position in the list does not matter.

**Add your private channel as a secondary. Never rename or re-key the primary.** A radio with a renamed primary moves to a different frequency and ends up alone, off the public mesh and out of reach of the relays.

## What private does and does not mean

- **Other people's radios still relay your messages.** They pass along packets they cannot read. That is what lets a private message cross town.
- **The text is hidden. The envelope is not.** Anyone listening can see that your radio sent something and which radio it was addressed to, but not what it says.
- **Everyone with the key can read everything on the channel,** including messages recorded earlier. There is no way to take a key back from one person. If a key gets out, or someone leaves the group, make a new channel with a new key and share it again.
- **Anyone with the key can pose as anyone else on the channel.** Among family that is fine; keep it in mind for larger groups.
- **Do not put a private key on a radio you leave unattended,** such as a solar relay. It relays your messages without the key, and a key on a radio someone could walk off with is not private.

## 1. Create the channel

Do this on one radio. You will copy it to the others in the next step.

### Android

1. Connect the app to your radio. The **Channels** row stays grayed out until it is connected.
2. Go to **Settings**, then tap **Channels** under **Configuration**.
3. Tap **+** to add a channel.
4. Give it a short name, such as `Family`. Naming the channel generates a new 256-bit key for you. Leave MQTT uplink and downlink off.
5. Tap **Save**. The change is so far only on your phone.
6. Tap **Send** at the bottom of the channel list to write it to the radio. If you leave the screen without tapping **Send**, the channel is thrown away.

### iPhone and iPad

1. Connect the app to your radio.
2. Go to **Settings** > **Radio Configuration** > **Channels**.
3. Add a channel, give it a short name, and generate a new key for it. Set its role to secondary and leave MQTT uplink and downlink off.
4. Save.

Meshtastic's documentation does not list the iPhone steps button by button, and the labels change between app versions. If yours looks different, ask in the [Discord](https://discord.gg/8Btn3fck2U).

Do not name a channel `admin`. That name is reserved for an older remote-control feature.

## 2. Share it, and choose Add

On the radio that has the channel, open the app's channel sharing screen (**Share Channels** on Android, **Share QR Code** in Settings on iPhone) and select only the private channel. The app shows a QR code and a link.

On each other phone, with its own radio connected, scan the QR code. The app asks whether to **Add Channels** or **Replace Channels**.

**Choose Add.** Add keeps the channels and radio settings already on that radio and appends yours. Replace wipes every channel on the radio and applies the sender's radio settings as well.

Share the code in person. Anyone who gets a copy of it has the key, so do not post it in a group chat or on social media. Print a copy and keep it with your storm papers: if a radio is reset, the printed code puts the channel back.

## 3. Test it

1. On one radio, open the new channel in the **Messages** tab and send a short message.
2. Check that it arrives on the others. Put the radios in different rooms first, so you are testing the radios and not the phones.
3. Have everyone send one. The storm is the wrong time to learn the app.

If a message shows **Channel/key mismatch**, or simply never arrives, the name or key differs on one radio. Share the code to that radio again.

## Sharing your location privately

By default a radio that shares its position does so on the primary channel, where everyone can see it. You can send it to your private channel instead:

1. In the primary channel's settings, turn position sharing off.
2. In your private channel's settings, turn position sharing on and choose how precise it should be.

Only one channel gets automatic position updates: the first secondary channel in the list that has position sharing turned on. This needs firmware 2.7.1 or newer. Public channels are limited to a coarse position on newer firmware, so a private channel is the way to share an exact one.

Turning position off on the primary also takes your node off the map on our [Network Status](/status/) page. That is your choice to make.

## Direct messages are a different thing

A direct message to one person is encrypted so that only the two radios involved can read it, with no channel needed. For a conversation between two people, use a direct message. For a household or a group, use a private channel.

If the app warns about a **key mismatch** on a contact, or shows a red crossed-out key, that radio's identity has changed since yours last saw it. Usually it was reset or reflashed. Check with the person some other way before sending anything sensitive.

## Next steps

- [Using the Mesh Day to Day](/guides/using-the-mesh/) covers what the delivery marks mean and how to be a good neighbor on the public channel.
- [Hurricane Season Preparedness](/guides/hurricane-preparedness/) has the checklist this channel is part of.
