// What the steps' panel (guidePanel.ts) puts a Copy button beside: a file's full path in an inline code block.
// Pure, and passed to the panel's page as its own source (isPath.toString()), so the two read paths alike.

/** Whether text is a file's full path: a drive (C:\ or C:/), a root (/) or a share (\\), and an extension. */
export function isPath(text: string): boolean {
    return /^([A-Za-z]:[\\/]|\/|\\\\)[^\n]+\.[A-Za-z0-9]+$/.test(text.trim());
}
