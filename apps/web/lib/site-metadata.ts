/**
 * Page metadata for link previews (Next.js metadata API). No address is set:
 * Next.js fills `metadataBase` from the deployment, and the preview picture
 * comes from `app/opengraph-image.png` by the file convention once it exists.
 */

import type { Metadata } from "next";

export const PITCH = "Links die quietly. Link Necromancer shows what the page said when you linked it, and brings it back.";

const NAME = "Link Necromancer";

export const SITE_METADATA: Metadata = {
  title: NAME,
  description: PITCH,
  openGraph: { type: "website", siteName: NAME, title: NAME, description: PITCH },
  twitter: { card: "summary_large_image", title: NAME, description: PITCH },
};
