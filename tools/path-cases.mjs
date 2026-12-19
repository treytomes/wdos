/** Shared namespace goldens. Provider-root floors are a separate host-only API. */
/** @typedef {{path:string,cwd?:string,root?:string,expected:string|null}} PathCase */

/** @type {PathCase[]} */
export const NAMESPACE_CASES = [
  {path:'/',expected:'/'}, {path:'//',expected:'/'}, {path:'///',expected:'/'},
  {path:'/a',expected:'/a'}, {path:'/a/b',expected:'/a/b'},
  {path:'/a/b/',expected:'/a/b'}, {path:'/a//b/',expected:'/a/b'},
  {path:'/a/./b',expected:'/a/b'}, {path:'/a/./b/../b',expected:'/a/b'},
  {path:'/a/b/..',expected:'/a'}, {path:'/a/b/../..',expected:'/'},
  {path:'/..',expected:'/'}, {path:'/../../a',expected:'/a'},
  {path:'/../a/../../..',expected:'/'},
  {path:'/Case/Sensitive',expected:'/Case/Sensitive'}, {path:'/a/../A',expected:'/A'},
  {path:'',cwd:'/a/b',expected:'/a/b'}, {path:'.',cwd:'/a/b',expected:'/a/b'},
  {path:'./x',cwd:'/a/b',expected:'/a/b/x'}, {path:'..',cwd:'/a/b',expected:'/a'},
  {path:'../..',cwd:'/a/b',expected:'/'}, {path:'../../..',cwd:'/a/b',expected:'/'},
  {path:'x/../y',cwd:'/a',expected:'/a/y'},
  {path:'',expected:'/'}, {path:'x',expected:'/x'},
  {path:'a..b/.wdos.json',expected:'/a..b/.wdos.json'},
  {path:'C:/Case',expected:'/C:/Case'},
  {path:'~',cwd:'/tmp',expected:'/tmp/~'},
  {path:'~name/x',cwd:'/tmp',expected:'/tmp/~name/x'},
  {path:'/Case/é/😀',expected:'/Case/é/😀'},
  {path:'/a space/\t',expected:'/a space/\t'},
];

/** @type {PathCase[]} */
export const BYTE_LIMIT_CASES = [
  {path:`/${'é'.repeat(127)}x`,expected:`/${'é'.repeat(127)}x`},
  {path:`/a/${'x'.repeat(255)}`,expected:`/a/${'x'.repeat(255)}`},
  {path:`/${'😀'.repeat(63)}xyz`,expected:`/${'😀'.repeat(63)}xyz`},
];

/** @type {PathCase[]} */
export const INVALID_NAMESPACE_CASES = [
  {path:'\0',expected:null}, {path:'a\0b',expected:null},
  {path:'/a/\0/b',expected:null}, {path:'/bad\0/../good',expected:null},
  {path:`/${'x'.repeat(256)}`,expected:null},
  {path:`/${'é'.repeat(128)}`,expected:null},
  {path:`/${'😀'.repeat(64)}/../good`,expected:null},
  {path:'x',cwd:'/a\0/b',expected:null},
  {path:'/absolute',cwd:`/${'x'.repeat(256)}`,expected:null},
  {path:'x',cwd:'a/b',expected:null},
];

// The compiled normalizer operates on full absolute namespace paths. It has no
// provider-local root parameter; do not fake those semantics with a second
// normalization implementation in the test adapter.
/** @type {PathCase[]} */
export const PROVIDER_ROOT_CASES = [
  {path:'/x',cwd:'/',root:'/dev',expected:'/dev/x'},
  {path:'..',cwd:'/',root:'/dev',expected:'/dev'},
  {path:'../../x',cwd:'/dev',root:'/dev',expected:'/dev/x'},
  {path:'/../x',cwd:'/home',root:'/dev',expected:'/dev/x'},
  {path:'/a/b',cwd:'/',root:'/dev/console',expected:'/dev/console/a/b'},
];
