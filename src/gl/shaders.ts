// 全部 GLSL ES 3.00 着色器源码。
// 关键设计:
//  1) DEM 按 tile 上传为 R32F 纹理,带 2px 重叠边带,片元内 8 邻域 Horn 求法线
//  2) 多方向光源加权 + 坡向自适应项,北坡由补光和天光托底,绝不归零
//  3) SSAO 在法线/深度场上做半球采样;阴影沿主光方向步进
//  4) 水面用压平高程采样,法线强制朝上

export const QUAD_VS = `#version 300 es
in vec2 a_pos;
out vec2 v_uv;
void main() {
  v_uv = a_pos * 0.5 + 0.5;
  gl_Position = vec4(a_pos, 0.0, 1.0);
}`;

const HEADER = `#version 300 es
precision highp float;
precision highp sampler2DArray;
in vec2 v_uv;
uniform vec2 u_demSize;      // 全幅 DEM 像素尺寸
uniform float u_tileSize;    // 切片逻辑边长(不含边带)
uniform float u_border;      // 边带像素
uniform float u_cellSize;    // 像元地面尺寸
uniform float u_zScale;      // 垂直夸张后的 z 单位 = ve / cellSize
const float NODATA = -1e9;   // 无效值哨兵(与 TS 侧 NODATA_SENTINEL 一致)
bool isNoData(float v) { return v < -1e8; }
`;

const SAMPLERS = `
uniform sampler2DArray u_tiles;
uniform ivec2 u_tilesGrid;  // (tilesX, tilesY)

// 把全幅像素坐标映射到纹理数组层+局部 uv
vec3 locateTile(vec2 pixel) {
  vec2 p = clamp(pixel, vec2(0.5), u_demSize - 0.5);
  vec2 tile = floor(p / u_tileSize);
  vec2 local = mod(p, u_tileSize);
  float layer = tile.y * float(u_tilesGrid.x) + tile.x;
  vec2 uv = (local + u_border + 0.5) / (u_tileSize + 2.0 * u_border);
  return vec3(uv, layer);
}

float sampleElev(vec2 pixel) {
  return texture(u_tiles, locateTile(pixel)).r;
}
`;

// ---------- Pass 1: 法线 + 坡向 + 坡度 ----------
export const NORMAL_FS = HEADER + SAMPLERS + `
out vec4 outNormal; // xyz 法线(视图地形坐标), w 坡向(归一化 0~1)
void main() {
  vec2 px = v_uv * u_demSize;
  float c = sampleElev(px);
  if (isNoData(c)) {
    outNormal = vec4(0.0, 0.0, 1.0, 0.5);
    return;
  }
  float nw = sampleElev(px + vec2(-1.0, -1.0));
  float n  = sampleElev(px + vec2( 0.0, -1.0));
  float ne = sampleElev(px + vec2( 1.0, -1.0));
  float w  = sampleElev(px + vec2(-1.0,  0.0));
  float e  = sampleElev(px + vec2( 1.0,  0.0));
  float sw = sampleElev(px + vec2(-1.0,  1.0));
  float s  = sampleElev(px + vec2( 0.0,  1.0));
  float se = sampleElev(px + vec2( 1.0,  1.0));
  // 无效邻域用中心值代替
  if (isNoData(nw)) nw = c; if (isNoData(n)) n = c; if (isNoData(ne)) ne = c;
  if (isNoData(w))  w = c;  if (isNoData(e)) e = c;
  if (isNoData(sw)) sw = c; if (isNoData(s)) s = c; if (isNoData(se)) se = c;

  float gx = ((ne + 2.0*e + se) - (nw + 2.0*w + sw)) * 0.125 * u_zScale;
  float gy = ((sw + 2.0*s + se) - (nw + 2.0*n + ne)) * 0.125 * u_zScale;
  // 地形坐标:x 东, y 北(屏幕向下故取反), z 上
  vec3 normal = normalize(vec3(-gx, gy, 1.0));
  // 标准坡向(北=0 顺时针):梯度指向上坡,加 π 取坡面朝向
  float aspect = atan(gx, -gy) + 3.14159265;
  if (aspect >= 6.2831853) aspect -= 6.2831853;
  outNormal = vec4(normal, aspect / 6.2831853);
}`;

// ---------- Pass 2: 环境光遮蔽 SSAO ----------
export const AO_FS = HEADER + SAMPLERS + `
uniform sampler2D u_normalTex;
uniform int u_radius;
out float outAO;

float elevAt(vec2 pixel) {
  vec2 p = clamp(pixel, vec2(0.5), u_demSize - 0.5);
  vec2 tile = floor(p / u_tileSize);
  vec2 local = mod(p, u_tileSize);
  float layer = tile.y * float(u_tilesGrid.x) + tile.x;
  vec2 uv = (local + u_border + 0.5) / (u_tileSize + 2.0 * u_border);
  return texture(u_tiles, vec3(uv, layer)).r;
}

void main() {
  vec2 px = v_uv * u_demSize;
  vec4 n4 = texture(u_normalTex, v_uv);
  float c = elevAt(px);
  if (isNoData(c)) { outAO = 1.0; return; }
  vec3 n = normalize(n4.xyz);

  float occlusion = 0.0;
  float weightSum = 0.0;
  // 螺旋偏移,确定性采样(无随机纹理依赖)
  for (int i = 0; i < 24; i++) {
    float fi = float(i);
    float ang = fi * 2.399963;                       // 黄金角
    float r = (1.0 + mod(fi * 7.0, float(u_radius))); // 1..radius
    vec2 off = vec2(cos(ang), sin(ang)) * r;
    float h = elevAt(px + off);
    if (isNoData(h)) continue;
    vec3 dir = normalize(vec3(off * u_cellSize, (h - c) * u_zScale * u_cellSize));
    // 半球内样本:法线朝向一致才计入
    float facing = max(dot(n, dir), 0.0);
    float rangeFade = 1.0 - smoothstep(float(u_radius) * 0.6, float(u_radius), r);
    // 邻居高于视线方向 => 遮蔽
    float horizon = clamp((h - c) * u_zScale / max(r, 1.0), 0.0, 2.0);
    occlusion += horizon * facing * rangeFade;
    weightSum += facing * rangeFade;
  }
  float ao = 1.0 - 0.85 * (weightSum > 0.0 ? occlusion / weightSum : 0.0);
  outAO = clamp(ao, 0.0, 1.0);
}`;

// ---------- Pass 3: 主光方向软阴影(光线步进) ----------
export const SHADOW_FS = HEADER + SAMPLERS + `
uniform vec3 u_sunDir;     // 光线射向地方向
uniform int u_step;
uniform int u_maxDist;
out float outShadow;

float elevAt(vec2 pixel) {
  vec2 p = clamp(pixel, vec2(0.5), u_demSize - 0.5);
  vec2 tile = floor(p / u_tileSize);
  vec2 local = mod(p, u_tileSize);
  float layer = tile.y * float(u_tilesGrid.x) + tile.x;
  vec2 uv = (local + u_border + 0.5) / (u_tileSize + 2.0 * u_border);
  return texture(u_tiles, vec3(uv, layer)).r;
}

void main() {
  vec2 px = v_uv * u_demSize;
  float c = elevAt(px);
  if (isNoData(c) || u_sunDir.z >= -0.05) { outShadow = 1.0; return; }
  vec2 horiz = normalize(u_sunDir.xy);
  float slopeRay = -u_sunDir.z / max(length(u_sunDir.xy), 1e-4); // 每水平像素光线抬升
  float shade = 1.0;
  float traveled = 0.0;
  for (int d = 1; d < 256; d++) {
    if (d > u_maxDist / u_step) break;
    traveled += float(u_step);
    vec2 sp = px + horiz * traveled;
    if (sp.x < 0.5 || sp.y < 0.5 || sp.x > u_demSize.x - 0.5 || sp.y > u_demSize.y - 0.5) break;
    float h = elevAt(sp);
    if (isNoData(h)) continue;
    float rayZ = c + traveled * slopeRay * u_zScale;
    if (h > rayZ) {
      shade = 0.0;
      break;
    }
    // 半影:接近光线高度时给软过渡
    float penumbra = smoothstep(rayZ, rayZ + 2.5 * u_zScale, h);
    shade = min(shade, 1.0 - penumbra * 0.7);
  }
  outShadow = shade;
}`;

// ---------- Pass 4: 最终合成 ----------
export const COMPOSITE_FS = HEADER + SAMPLERS + `
#define MAX_LIGHTS 6
uniform sampler2D u_normalTex;
uniform sampler2D u_aoTex;
uniform sampler2D u_shadowTex;
uniform sampler2D u_rampTex;      // 256x1 设色 LUT
uniform sampler2D u_waterMaskTex; // R32F 0/1
uniform int u_lightCount;
uniform vec3 u_lights[MAX_LIGHTS];    // xyz 方向(射向地面)
uniform float u_intensity[MAX_LIGHTS];
uniform float u_ambient;
uniform float u_aspectAdaptive;
uniform float u_shadowStrength;
uniform float u_aoStrength;
uniform float u_contrast;
uniform float u_brightness;
uniform float u_hypsoBlend;       // 0=纯晕渲 1=纯设色
uniform int u_hypsoEnabled;
uniform vec2 u_rampRange;
uniform vec3 u_waterColor;
out vec4 outColor;

vec3 rampColor(float elev) {
  float t = clamp((elev - u_rampRange.x) / max(u_rampRange.y - u_rampRange.x, 1e-6), 0.0, 1.0);
  return texture(u_rampTex, vec2(t, 0.5)).rgb;
}

void main() {
  vec2 px = v_uv * u_demSize;
  float centerElev = sampleElev(px);
  vec4 n4 = texture(u_normalTex, v_uv);
  vec3 n = normalize(n4.xyz);
  float aspect = n4.w * 6.2831853;
  float water = texture(u_waterMaskTex, v_uv).r;

  // ---- 多方向光源漫反射(各灯独立 clamp,北坡不会全黑) ----
  float diffuse = 0.0;
  float weightSum = 0.0;
  for (int i = 0; i < MAX_LIGHTS; i++) {
    if (i >= u_lightCount) break;
    vec3 L = normalize(u_lights[i]);
    // 灯方向存的是"射向地面",受光用 -L
    float ndl = dot(n, -L);
    float term = clamp(ndl, 0.0, 1.0);
    // 坡向自适应:主光(index 0)随坡面朝向减弱时,补一个顺坡向虚拟光,
    // 保证任何坡向都有方向性明暗而非死黑。地形坐标:x 东,y 北
    if (i == 0 && u_aspectAdaptive > 0.0) {
      vec3 slopeDir = normalize(vec3(sin(aspect), cos(aspect), 0.55));
      float adapt = max(dot(n, slopeDir), 0.0) * u_aspectAdaptive * (1.0 - term);
      term += adapt;
    }
    diffuse += term * u_intensity[i];
    weightSum += u_intensity[i];
  }
  diffuse = weightSum > 0.0 ? diffuse / weightSum : 0.0;

  // ---- 天光(环境)托底:最低也有 ambient,杜绝北坡全黑 ----
  float ao = mix(1.0, texture(u_aoTex, v_uv).r, u_aoStrength);
  float shade = mix(1.0, texture(u_shadowTex, v_uv).r, u_shadowStrength);
  float hill = (u_ambient * ao + diffuse * shade) * ao;
  hill = clamp((hill - 0.5) * u_contrast + 0.5, 0.0, 1.0) * u_brightness;

  // 水面:压平后法线强制朝上,只保留柔和天光与轻微主光,另着水色
  if (water > 0.5) {
    float waterShade = u_ambient + 0.25 * shade;
    vec3 waterTint = u_waterColor * clamp(waterShade + 0.35, 0.0, 1.0);
    outColor = vec4(waterTint, 1.0);
    return;
  }

  vec3 paper = vec3(hill);
  if (u_hypsoEnabled == 1) {
    vec3 hypso = rampColor(centerElev);
    // 设色底图上叠加晕渲明暗(正片叠底风格)
    vec3 shaded = hypso * (0.45 + 0.85 * hill);
    paper = mix(vec3(hill), shaded, u_hypsoBlend);
  }

  // 无效值:透明,导出时由纸张底色填充
  if (isNoData(centerElev)) {
    outColor = vec4(paper, 0.0);
  } else {
    outColor = vec4(paper, 1.0);
  }
}
`;
