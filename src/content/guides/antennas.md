---
title: "Choosing and Fitting an Antenna"
description: "When a new antenna is worth it, how to tell the connectors apart, what to buy for a handheld or a rooftop, and how to check that it helped."
difficulty: beginner
category: hardware
order: 0
readingTime: 9
prerequisites:
  - A Meshtastic radio already set up on the Charleston mesh
lastUpdated: 2026-12-02
---

## Overview

The antenna is the cheapest part of a Meshtastic radio to improve and the easiest to get wrong. This guide covers whether you need a new one at all, how to buy one that fits, and how to tell whether it made a difference.

Two rules come before everything else:

- **Never power a radio without an antenna attached.** Meshtastic's documentation warns that a signal sent with no antenna "can reflect back and damage the device." That includes plugging in USB to charge or flash.
- **Where the radio sits matters more than what is screwed onto it.** Moving a radio from a ground-floor desk to an upstairs window does more than any antenna swap. [Lowcountry Coverage and Node Placement](/guides/lowcountry-coverage/) explains why.

## Do you need a new antenna?

If your radio already reaches the nodes you want to reach, no. Meshtastic's own advice is: "If you have sufficient range with your existing aerial, skip this section."

If it does not, the antenna in the box is a fair suspect. Meshtastic describes stock antennas as coming from "mixed bags" that "may not have been designed or tuned for your given frequency range." Volunteers who measured the antennas shipped with several popular boards, including the T-Beam and T-Echo, found them poorly matched at 915 MHz and marked them as not recommended.

A badly matched antenna wastes power in both directions. It is also the one upgrade that costs about ten dollars.

## What to look for

- **Made for 915 MHz.** The US band is 902 to 928 MHz. An antenna for 868 MHz (Europe) or 433 MHz will fit and will work badly. Meshtastic notes that "a lot of cheap antennas come labeled with an incorrect working frequency."
- **The right connector** for your radio. See the next section.
- **A believable gain figure.** For a handheld or an indoor node, 2 to 5 dBi is plenty. Be wary of small antennas that claim 10 dBi or more; Meshtastic advises avoiding sellers who "claim huge gain figures on omni-directional aerials."
- **A seller who states the tuned frequency** and, ideally, publishes a datasheet.

Meshtastic keeps a list of [antennas its community recommends](https://meshtastic.org/docs/hardware/antennas/) and a set of [volunteer test reports](https://github.com/meshtastic/antenna-reports). The Gizont antenna on our [resources page](/resources/#resource-gizont-antenna) is from a family on that list, and one Gizont model measured well in those tests. The reports check how well an antenna is matched to the frequency, on a single sample each. They are a good way to avoid a bad antenna, not a ranking of the best one.

## Connectors: check before you buy

Most returns happen because the antenna does not fit. There are three connectors you will meet.

| Connector | What it looks like | Where you find it |
|---|---|---|
| **SMA** | Threaded, about the width of a pencil. The antenna side has a **pin** in the center | Most screw-on Meshtastic antennas |
| **RP-SMA** | Same thread, but the antenna side has a **hole** in the center | Wi-Fi routers and Wi-Fi antennas |
| **U.FL**, also sold as IPEX | A tiny round snap-on socket on the circuit board, a few millimeters across | On the board of most Meshtastic radios |

SMA and RP-SMA screw together but do not make contact. Look into the end of the antenna: an SMA antenna has a pin, and the socket it screws onto has a hole. If both have a pin, or both have a hole, one of them is RP-SMA.

Many radios have only a U.FL socket on the board, and reach a screw-on antenna through a short adapter cable, called a pigtail, that ends in an SMA socket. Some radios include one and some do not.

| Radio | What Meshtastic's documentation lists |
|---|---|
| Heltec V3 | U.FL on the board. The antenna in the box plugs straight into it. A screw-on antenna needs a U.FL to SMA pigtail |
| LilyGo T-Beam Supreme | U.FL on the board. Many are sold with an SMA socket already fitted, so look at yours |
| RAK WisBlock | U.FL on the board |
| LilyGo T-Echo | U.FL on the board, inside the case |
| Seeed T1000-E | Antenna is internal and cannot be changed |

Look at the radio in your hand before ordering. Sellers change what they bundle.

U.FL sockets are delicate. Press the plug straight down until it clicks, pull it straight up to remove it, and plan on doing that a handful of times, not dozens.

## Which antenna for which job

- **A radio you carry:** a short flexible whip of 2 to 3 dBi. It gets tilted every way, and a low-gain antenna forgives that.
- **A radio on a windowsill or shelf:** a 3 to 5 dBi whip, standing straight up.
- **A rooftop or mast:** a weatherproof fiberglass antenna of 3 to 6 dBi, mounted dead vertical, with the radio in a box right beside it.

Higher gain is not simply better. A high-gain antenna does not add power; it flattens the signal into a thin disc aimed at the horizon. That reaches further on flat ground and misses anything above or below it, and it has to be exactly upright. [Lowcountry Coverage and Node Placement](/guides/lowcountry-coverage/#antennas) has the details, and the legal reason to stay at or below 6 dBi.

## Fitting it

1. Unplug the radio and switch it off.
2. Unscrew the old antenna and screw the new one on finger-tight. No tools; overtightening breaks the socket.
3. Stand it straight up. The antennas on the mesh are vertical, and yours should match.
4. Keep it clear of metal. A foot or two from window screens, gutters, filing cabinets and appliances is a reasonable aim.
5. Do not press it flat against a wall. Meshtastic notes that signal sent toward a wall the antenna is mounted on "will be largely lost."

## Keep the cable short

Coax cable between the radio and the antenna throws signal away, and the thin cable used for pigtails throws away the most. At 915 MHz, about 13 ft of thin RG-174 cable or 18 ft of RG-58 loses half your power, in both directions.

For a pigtail of a few inches this does not matter. For an antenna on the roof it matters a great deal, which is why the usual answer is to put the whole radio outside next to the antenna. Meshtastic's documentation says the same: "It is often more effective to place a node outside than to have it indoors with the antenna outside." The [coverage guide](/guides/lowcountry-coverage/#cable-loss) has a loss table, and [Building a Solar Relay Node](/guides/solar-relay-build/) shows an outdoor build.

## Did it help?

Change one thing and compare.

1. Before swapping, put the radio where it normally lives and note how many nodes it hears over an hour, and the signal figures for two or three nodes you see reliably.
2. Swap the antenna. Put the radio back in exactly the same spot.
3. Compare the same nodes over another hour.

The mesh is busier at some times than others, so look at the same nodes' signal figures more than the raw count. [Lowcountry Coverage and Node Placement](/guides/lowcountry-coverage/#testing-coverage) explains how to read them.

If you want a measurement, a pocket antenna analyzer such as a NanoVNA shows how well an antenna is matched at 915 MHz. Meshtastic's guideline is an SWR below 2. It cannot tell you how well the antenna radiates, only that it is not badly mistuned. Someone in the [Discord](https://discord.gg/8Btn3fck2U) probably has one and will check an antenna for you.

## Outdoor antennas and lightning

An antenna on a mast is a path for lightning, and this is Charleston. The National Electrical Code has rules for outdoor antennas and masts, including grounding the mast and bonding that ground to the building's electrical ground. Follow your local code, and ask an electrician if you are unsure. Keep antennas and cables well away from power lines.

A small radio in a plastic box under the eaves, with a short antenna and no cable into the house, avoids most of this. It is another reason to keep the radio at the antenna.

## Next steps

- [Lowcountry Coverage and Node Placement](/guides/lowcountry-coverage/) covers placement, which matters more than the antenna.
- [Resources](/resources/) lists the antenna we suggest for a first upgrade.
- [Building a Solar Relay Node](/guides/solar-relay-build/) for a permanent outdoor node.
