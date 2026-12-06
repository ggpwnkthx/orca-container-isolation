// The Containerfiles and the wrappers are embedded at build time.
declare module "*Containerfile" {
  const content: string;
  export default content;
}

declare module "*chromium.sh" {
  const content: string;
  export default content;
}

declare module "*box-browser.cjs" {
  const content: string;
  export default content;
}

declare module "*bwrap.sh" {
  const content: string;
  export default content;
}

declare module "*drop-caps.c" {
  const content: string;
  export default content;
}
