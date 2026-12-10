---
type: about
pageTitle: About the Charleston Mesh
pageDescription: Learn about the Charleston mesh radio community - our mission, how to get involved, and frequently asked questions
hero:
  title: About CHS Mesh
  subtitle: Building resilient, community-owned communication infrastructure in Charleston
  size: small
mission:
  heading: Our Mission
  intro: >-
    CHS Mesh is a volunteer-run community group dedicated to building and maintaining an open, decentralized mesh communication network across the Charleston, South Carolina area.
  leadIn: "We believe in the power of community-owned infrastructure. Our mesh network provides:"
  bullets:
    - title: Emergency resilience
      description: The mesh does not depend on cell towers or the internet. It does depend on relays and members' radios staying up, and it is not a substitute for 911
    - title: Privacy
      description: No accounts, no carrier, no central server. The public channel is readable by anyone with a radio; private channels use a key only you hand out
    - title: Accessibility
      description: Free to use with affordable hardware (about $30-75 to get started)
    - title: Education
      description: Learn about radio technology, networking, and open-source hardware
  outro: Whether you're interested in emergency preparedness, outdoor adventures, messaging without a carrier, or just love tinkering with technology, you're welcome here.
getInvolved:
  heading: Get Involved
  cards:
    - title: Join the Chat
      description: Connect with local mesh enthusiasts on Discord. Ask questions, share experiences, and stay updated.
      icon: chat
      cta:
        label: Join Discord
        href: '@links.discord'
        variant: primary
    - title: Run a Node
      description: Expand network coverage by setting up your own node. Even a simple client helps the mesh.
      icon: radio
      cta:
        label: Pick a Radio
        href: /guides/choosing-first-device/
        variant: primary
    - title: Host a Relay
      description: Have a rooftop, a tower or a tall building? A relay up high does more for coverage than anything else.
      icon: radio
      cta:
        label: Relay Sites
        href: /relay-sites/
        variant: primary
    - title: Meet Up
      description: Meet other members in person and get help with your setup. Meetups are announced in Discord first.
      icon: calendar
      cta:
        label: View Meetups
        href: /meetups/
        variant: outline
    - title: Share a Build
      description: Built a node, a solar relay or an enclosure? Add it to the gallery so others can learn from it.
      icon: radio
      cta:
        label: Member Builds
        href: /builds/
        variant: outline
    - title: Write a Guide
      description: Know something the next newcomer will need? Submit a guide or fix one that is out of date.
      icon: chat
      cta:
        label: Browse Guides
        href: /guides/
        variant: outline
community:
  heading: Our Community
  intro: >-
    CHS Mesh is run entirely by volunteers who are passionate about open communication technology. We're always looking for help with:
  roles:
    - name: Community Organizers
      description: Volunteers who help coordinate meetups and events
    - name: Technical Contributors
      description: Members who help with node setup and network planning
    - name: Content Creators
      description: Contributors who write guides and documentation
  ctaText: Interested in helping out?
  ctaLabel: Join our Discord and introduce yourself.
  ctaHref: '@links.discord'
faqs:
  - question: What is Meshtastic?
    answer: >-
      Meshtastic is an open-source project that turns affordable LoRa radios into a mesh network. It allows text messaging, GPS location sharing, and telemetry data exchange without any cell service or internet connection.
  - question: Do you only use Meshtastic?
    answer: >-
      No. The Charleston-area network runs on Meshtastic today, so our guides and the settings on this site are written for it. The group itself is open to any LoRa mesh project, MeshCore included. If you run something else, or want to try it here, come to a meetup or say so on Discord.
  - question: Do I need a ham radio license?
    answer: >-
      No. Meshtastic operates on the 915 MHz ISM band in the US, which does not require a license. You must stay within the FCC Part 15 limits for the band. The 1 watt figure often quoted applies to wide (500 kHz) modes, and the LongFast preset is narrower than that, so keep transmit power modest and do not add amplifiers.
  - question: How far can Meshtastic communicate?
    answer: >-
      Range depends heavily on terrain, antenna quality, and node placement. Typical urban range is 1-3 miles, but with elevated nodes and good line-of-sight, ranges of 10+ miles are common. The mesh network extends range by hopping messages through intermediate nodes.
  - question: What radios work with Meshtastic?
    answer: >-
      Popular radios include the Heltec V3, LilyGo T-Beam Supreme, LilyGo T-Echo and RAK WisBlock. Boards built on the nRF52 chip, such as the T-Echo and RAK WisBlock, run much longer on a battery than ESP32 boards like the Heltec and T-Beam. See our Resources page for specific recommendations.
  - question: How do I connect to the Charleston mesh?
    answer: >-
      Set the region to US and the modem preset to LongFast, and leave everything else on its defaults. Check the preset: newer firmware starts US radios on a different one, and radios on different presets cannot hear each other. Our Join the Charleston Mesh guide, on the Guides page, has a QR code that sets both in one tap. If you are in range of the network, local nodes then appear in the app, usually within the hour.
  - question: Is the network private?
    answer: >-
      Not by default. The public channel uses a key that every Meshtastic radio has, so anyone with a radio can read it. Treat it as public. Direct messages are encrypted for the person you send them to, and you can add a private channel with its own key for family or friends. Your node name, and your position if you share it, appear on public maps, including our Network Status page. Sharing your position is optional.
  - question: Does this website track me?
    answer: >-
      We count visits with Umami, an open-source analytics tool we host ourselves. It sets no cookies, does not store IP addresses, and does not follow you to other sites. It records page views and a few actions: opening a submission form, submitting one, and clicking a link on the Resources page. If your browser sends Do Not Track or Global Privacy Control, the analytics script is not loaded at all. Our submission forms use Cloudflare Turnstile to block spam, which loads a script from Cloudflare on each page. Separately, the Network Status page shows nodes heard on the public LongFast channel; message text is never stored.
contactCta:
  heading: Have Questions?
  body: We're happy to help. Reach out on Discord.
  ctas:
    - label: Join Discord
      href: '@links.discord'
      variant: primary
---
