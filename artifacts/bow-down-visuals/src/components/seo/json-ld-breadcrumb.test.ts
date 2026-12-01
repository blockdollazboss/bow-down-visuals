/* Stack 1000 C07 — BreadcrumbList pins.
   The SEO shell renders a visual breadcrumb on every page that uses
   it; the JSON-LD twin must name the same trail with absolute URLs,
   and must never emit a name-only item (no rich result can use one)
   for the current-page crumb when its URL is unknown. */
import { describe, expect, it } from "vitest";
import { breadcrumbJsonLd } from "./json-ld-builders";

describe("breadcrumbJsonLd", () => {
  it("builds the full trail when the current page passes its canonical path", () => {
    const ld = breadcrumbJsonLd(
      [
        { label: "Home", href: "/" },
        { label: "AI Tools", href: "/tools" },
        { label: "Free Hook & Title Check" },
      ],
      "/free-tools",
    );
    expect(ld["@type"]).toBe("BreadcrumbList");
    expect(ld.itemListElement).toEqual([
      { "@type": "ListItem", position: 1, name: "Home", item: "https://bowdownvisuals.com/" },
      { "@type": "ListItem", position: 2, name: "AI Tools", item: "https://bowdownvisuals.com/tools" },
      {
        "@type": "ListItem",
        position: 3,
        name: "Free Hook & Title Check",
        item: "https://bowdownvisuals.com/free-tools",
      },
    ]);
  });

  it("leaves the current-page crumb out when no canonical path is given, rather than emitting it name-only", () => {
    const ld = breadcrumbJsonLd([
      { label: "Home", href: "/" },
      { label: "For Creators" },
    ]);
    expect(ld.itemListElement).toEqual([
      { "@type": "ListItem", position: 1, name: "Home", item: "https://bowdownvisuals.com/" },
    ]);
  });

  it("positions are sequential even when a middle crumb has no URL", () => {
    const ld = breadcrumbJsonLd(
      [
        { label: "Home", href: "/" },
        { label: "Orphan" },
        { label: "Leaf", href: "/leaf" },
      ],
      "/leaf",
    );
    expect(ld.itemListElement.map((i) => i.position)).toEqual([1, 2]);
    expect(ld.itemListElement.map((i) => i.name)).toEqual(["Home", "Leaf"]);
  });
});
