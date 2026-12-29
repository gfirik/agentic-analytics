/**
 * Control and bidi characters never belong in a cell, a header, a name or a document: they recolour a terminal, set its
 * title, reverse the reading order of a report and split words the injection screen looks for (security spec §3).
 * Tab, line feed and carriage return stay.
 */
const HIDDEN = /(?![\t\n\r])[\p{Cc}\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/gu;

export const cleanText = (s: string): string => s.replace(HIDDEN, "");
