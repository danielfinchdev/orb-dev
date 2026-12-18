// A linked phone/browser may not call the PC-only `*.remove`; it moves the chat to the trash (`*.trash`), which the PC
// can undo. The desktop keeps the final delete.
export const removeMethod = (kind, mobile) => `${kind}.${mobile ? 'trash' : 'remove'}`;
