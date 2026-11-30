/** The Icon picker's catalogue, a set at a time (tools/icon-catalogue.ts makes them): a function
 *  that fetches the set's parts and gives its icons as text, one a line. */
declare module 'virtual:birb-icons/*' {
  const text: () => Promise<string>
  export default text
}
