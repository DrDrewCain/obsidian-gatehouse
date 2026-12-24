const LOOKUP = `
uniform sampler2D uPlace;
uniform sampler2D uGlow;
uniform sampler2D uState;
uniform sampler2D uLook;
uniform int uColumns;

ivec2 cellOf(float index) {
  int whole = int(index + 0.5);
  return ivec2(whole % uColumns, whole / uColumns);
}
`;

const DISTANCE = `
uniform vec2 uFade;

float fadeAt(float depth) {
  return 1.0 - 0.82 * smoothstep(uFade.x, uFade.y, depth);
}
`;

export const NODE_VERTEX = `
attribute float node;
${LOOKUP}
${DISTANCE}
uniform float uPixels;
uniform float uLeast;
uniform float uGrow;
uniform float uRest;
varying vec2 vSpot;
varying vec3 vRest;
varying vec3 vLive;
varying vec3 vKind;

const float REACH = 5.0;

void main() {
  ivec2 cell = cellOf(node);
  vec4 place = texelFetch(uPlace, cell, 0);
  vec4 look = texelFetch(uLook, cell, 0);
  vec4 state = texelFetch(uState, cell, 0);
  vec3 glow = texelFetch(uGlow, cell, 0).rgb;
  float energy = place.w;
  vec4 seen = modelViewMatrix * vec4(place.xyz, 1.0);
  float depth = max(-seen.z, 0.001);
  float size = look.w * (1.0 + 0.7 * energy + 0.35 * state.z) * state.x * uGrow;
  float pixels = size * uPixels / depth;
  float held = max(pixels, uLeast);
  float thin = pixels / held;
  float fade = fadeAt(depth) * thin * thin;
  seen.xy += position.xy * REACH * held * depth / uPixels;
  gl_Position = projectionMatrix * seen;
  vSpot = position.xy * REACH;
  vRest = look.rgb * (0.72 * mix(uRest, 1.0, max(state.z, state.w)) + 0.6 * state.z) * fade;
  vLive = glow * energy * energy * 3.4 * mix(fade, thin * thin, 0.6);
  vKind = vec3(state.w, state.y, 1.0 / max(held, 0.001));
}
`;

export const NODE_FRAGMENT = `
varying vec2 vSpot;
varying vec3 vRest;
varying vec3 vLive;
varying vec3 vKind;

const float REACH = 5.0;

void main() {
  float away = length(vSpot);
  float edge = 1.0 - smoothstep(0.55 * REACH, REACH, away);
  float core = exp(-away * away * 1.5);
  float mist = exp(-away * 1.15) * edge;
  float lesson = vKind.x;
  float weight = vKind.y;
  float band = 0.05 + vKind.z * 0.55;
  float ring = exp(-pow((away - 2.3) / band, 2.0)) * lesson * (0.16 + 0.84 * weight);
  vec3 light = vRest * (core * mix(1.0, 0.55, lesson) + mist * 0.12 + ring * 0.62);
  light += vLive * (core * 1.3 + mist * 0.42 + ring * 0.5);
  gl_FragColor = vec4(light, 1.0);
}
`;

export const LINK_VERTEX = `
attribute vec2 ends;
attribute float grown;
${LOOKUP}
${DISTANCE}
uniform float uLight;
uniform float uBend;
varying vec3 vLight;

void main() {
  float along = position.x;
  ivec2 near = cellOf(ends.x);
  ivec2 far = cellOf(ends.y);
  vec4 from = texelFetch(uPlace, near, 0);
  vec4 to = texelFetch(uPlace, far, 0);
  vec4 fromState = texelFetch(uState, near, 0);
  vec4 toState = texelFetch(uState, far, 0);
  float span = distance(from.xyz, to.xyz);
  float stretch = clamp(span / uBend, 0.0, 1.0);
  vec3 middle = (from.xyz + to.xyz) * 0.5 * (1.0 - 0.42 * stretch);
  float back = 1.0 - along;
  vec3 spot = from.xyz * back * back + middle * 2.0 * back * along + to.xyz * along * along;
  vec4 seen = modelViewMatrix * vec4(spot, 1.0);
  gl_Position = projectionMatrix * seen;
  vec3 tone = mix(texelFetch(uLook, near, 0).rgb, texelFetch(uLook, far, 0).rgb, along);
  float lesson = max(fromState.w, toState.w);
  float whisper = 1.0 - 0.6 * stretch * 4.0 * along * back;
  float lift = min(fromState.z, toState.z);
  float light = uLight * (1.0 + 0.45 * lesson) * whisper + lift * 0.42;
  float fromPull = from.w * back * back;
  float toPull = to.w * along * along;
  vec3 live = texelFetch(uGlow, near, 0).rgb * fromPull + texelFetch(uGlow, far, 0).rgb * toPull;
  vLight = (tone * light + live * 0.3) * fadeAt(-seen.z) * min(fromState.x, toState.x) * grown;
}
`;

export const LINK_FRAGMENT = `
varying vec3 vLight;

void main() {
  gl_FragColor = vec4(vLight, 1.0);
}
`;

export const STREAK_VERTEX = `
attribute vec4 head;
attribute vec4 tail;
attribute vec3 tone;
attribute vec3 glow;
uniform vec2 uView;
uniform float uPixels;
varying vec3 vLight;
varying vec2 vSpot;
varying float vCap;

void main() {
  vec4 headSeen = modelViewMatrix * vec4(head.xyz, 1.0);
  vec4 tailSeen = modelViewMatrix * vec4(tail.xyz, 1.0);
  vec4 headClip = projectionMatrix * headSeen;
  vec4 tailClip = projectionMatrix * tailSeen;
  float ahead = step(0.0, position.y);
  float open = step(0.5, headClip.w) * step(0.5, tailClip.w);
  vec2 way = (headClip.xy / max(headClip.w, 0.5) - tailClip.xy / max(tailClip.w, 0.5)) * uView;
  float span = length(way);
  vec2 along = span > 0.001 ? way / span : vec2(1.0, 0.0);
  vec2 across = vec2(along.y, -along.x);
  vec4 spot = mix(tailClip, headClip, ahead);
  float width = mix(tail.w, head.w, ahead) * uPixels / max(spot.w, 0.5);
  float held = max(width, 1.0);
  spot.xy += across * position.x * held * 2.0 / uView * spot.w;
  gl_Position = open > 0.5 ? spot : vec4(2.0, 2.0, 2.0, 1.0);
  vSpot = vec2(position.x, ahead);
  vCap = glow.z;
  vLight = tone * mix(glow.y, glow.x, ahead) * width / held;
}
`;

export const STREAK_FRAGMENT = `
varying vec3 vLight;
varying vec2 vSpot;
varying float vCap;

void main() {
  float across = max(0.0, 1.0 - vSpot.x * vSpot.x);
  float ends = mix(1.0, 1.0 - smoothstep(0.72, 1.0, vSpot.y), vCap);
  gl_FragColor = vec4(vLight * across * across * ends, 1.0);
}
`;

export const SPRITE_VERTEX = `
attribute vec4 place;
attribute vec3 tone;
attribute vec2 form;
varying vec2 vSpot;
varying vec3 vLight;
varying vec2 vForm;

void main() {
  vec4 seen = modelViewMatrix * vec4(place.xyz, 1.0);
  seen.xy += position.xy * place.w;
  gl_Position = projectionMatrix * seen;
  vSpot = position.xy;
  vLight = tone;
  vForm = form;
}
`;

export const SPRITE_FRAGMENT = `
varying vec2 vSpot;
varying vec3 vLight;
varying vec2 vForm;

void main() {
  float away = length(vSpot);
  float edge = 1.0 - smoothstep(0.6, 1.0, away);
  float core = exp(-away * away * 90.0) + exp(-away * 7.0) * 0.16 * edge;
  float ring = exp(-pow((away - 0.8) / vForm.y, 2.0)) * edge * 2.0;
  float wake = smoothstep(0.1, 0.8, away) * (1.0 - smoothstep(0.78, 0.84, away)) * 0.05;
  gl_FragColor = vec4(vLight * mix(core, ring + wake, vForm.x), 1.0);
}
`;

export const FINISH_VERTEX = `
varying vec2 vSpot;

void main() {
  vSpot = uv;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}
`;

export const FINISH_FRAGMENT = `
uniform sampler2D tDiffuse;
uniform vec3 uBackground;
uniform float uExposure;
uniform float uAspect;
varying vec2 vSpot;

float grainAt(vec2 spot) {
  return fract(52.9829189 * fract(dot(spot, vec2(0.06711056, 0.00583715))));
}

void main() {
  vec3 light = max(texture2D(tDiffuse, vSpot).rgb, vec3(0.0)) * uExposure;
  vec2 from = (vSpot - vec2(0.5, 0.52)) * vec2(min(uAspect, 1.6), 1.0);
  float middle = 1.0 - smoothstep(0.0, 1.15, length(from));
  vec3 space = uBackground * (0.62 + 1.1 * middle);
  vec3 shown = vec3(1.0) - exp(-light * 1.15);
  vec3 colour = space * (vec3(1.0) - shown) + shown;
  gl_FragColor = linearToOutputTexel(vec4(colour, 1.0));
  gl_FragColor.rgb += (grainAt(gl_FragCoord.xy) - 0.5) / 255.0;
}
`;
