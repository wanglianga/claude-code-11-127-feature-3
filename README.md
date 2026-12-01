# 字形工作台 Glyph Workbench

浏览器端的招牌字形设计工作台：把手绘风格的几何字形做成**可反复改笔画、排成词组、交给印刷方的矢量稿**。
纯前端应用（React + TypeScript + Canvas + SVG + IndexedDB），不生成系统字体、无后端、无登录账号。

- 设计空间 **y 轴向上为正**；每个轮廓 = 显式起点 + 首尾相接的**二次贝塞尔段**，直线用“控制点=两端中点”表示。
- 允许多轮廓重叠/嵌套，填充统一按 **非零绕数（non-zero winding）**；反向内轮廓形成孔洞。
- 相邻段**共用同一个端点 id**，移动端点不会留细缝；拆分/删除保持闭合与**稳定段身份**；零面积轮廓不能发布。
- 两种光栅化策略共用同一轮廓与 non-zero 规则：**直接法**（逐行对二次曲线求根）与**折线法**（受误差约束的自适应细分）。
- **双母版配对与中间字重插值**：同一字的细体/粗体母版，先做「同层轮廓排列 × 循环起点移动、方向不倒转」的最低代价配对（分支限界 + 预算，可穷举对照），再按确认映射做纯线性插值；每个请求的 `t` 都独立校验零面积/自交/接触/孔嵌套，合法才可导出。
- 导出保留**真实二次曲线（SVG `Q` 指令）**，不是放大的截图；工程可存 IndexedDB、可导出/导入 JSON。

## 技术栈

| 关注点 | 选型 |
| --- | --- |
| 框架/语言 | React 18 + TypeScript 5（strict） |
| 构建/开发 | Vite 5 |
| 画布 | Canvas 2D（`quadraticCurveTo` + ImageData 扫描线掩码） |
| 矢量 | 内联 SVG 与 `.svg` 文件导出（真实 Q 曲线 + `fill-rule="nonzero"`） |
| 持久化 | IndexedDB（库 `glyph-workbench`：对象库 `projects` + 插值会话 `interpSessions`） |
| 测试 | Vitest（几何/光栅化/模型 23 例 + 插值核心 29 例 + React SSR 4 例，共 56 例） |

## 本地启动

需要 Node 22（容器内固定 `/opt/node-22/bin/node`）。依赖走 npmmirror 镜像。

```bash
# 1. 安装依赖（若默认 npm 缓存目录无写权限，可指定临时缓存，见下）
npm install
#   备用：npm_config_cache=/tmp/npm-cache npm install

# 2. 开发服务器（默认 http://localhost:8000 ，监听 0.0.0.0）
npm run dev

# 3. 生产构建（先 tsc 类型检查，再 vite 打包到 dist/）
npm run build

# 4. 本地预览生产产物
npm run preview          # http://localhost:8000

# 5. 单元测试
npm test
```

### Docker / Compose 一键启动

交付物包含可一键启动的 `Dockerfile`（多阶段：Node 构建 → nginx 托管静态文件）与 `docker-compose.yml`。

```bash
docker compose up --build
# 打开 http://localhost:8000
```

> 当前隔离容器内没有 Docker 守护进程，无法在此执行 `docker build`；
> 但容器内等价的构建步骤 `npm run build` 已实际通过（见“验证记录”）。Dockerfile 仅用标准 `node:22-alpine` 与 `nginx:alpine` 镜像。

## 测试账号

本应用是**纯本地前端工具，没有账号/鉴权系统**，打开即用，数据保存在浏览器自身的 IndexedDB 中，不涉及服务端账号。

## 功能与需求对照

| 需求 | 实现位置 |
| --- | --- |
| y 向上设计空间、显式起点、首尾相接二次段、直线中点控制 | `src/core/geometry.ts` |
| 多轮廓重叠/嵌套、non-zero 填充、反向内轮廓成孔 | `src/core/rasterize.ts` |
| 共用端点、移动无细缝、拆分/删除保持闭合与段身份 | `src/core/model.ts` |
| 零面积/未闭合轮廓不能发布 | `model.validateForPublish` |
| 直接法逐采样位置求根；折线法自适应细分 | `rasterizeDirect` / `flattenGlyph` |
| 细分偏差 ≤ 当前显示坐标 0.25px、多点采样（非只查两端） | `src/core/flatten.ts` |
| 放大后重新细分；保持孔洞/相交，窄孔消失则继续细分，否则标未完成 | `flattenGlyph` + `checkTopology`（`CheckPanel` 自适应收紧 0.25→0.03） |
| 两策略同一 non-zero 规则；半开区间；切触不额外改绕数 | `halfOpenHit` / `splitAtYExtrema` + 切触专项测试 |
| Canvas 与 SVG 轴向变换一致 | `src/core/transform.ts`（`matrix(s 0 0 -s ox oy)`） |
| 外 CCW 内 CW 环形字样；反转内框孔填实 | `samples.makeRing` + `CheckPanel`③ |
| 控制点拉出端点包围盒，真实曲线极值定边界 | `geometry.segBounds/glyphBounds` + `samples.makeCurvedDiamond` + `CheckPanel`④ |
| 样句按字宽推进、非包围盒紧拼；负边距笔画伸出推进框 | `SampleLine.tsx`、`svg.exportLineSvg` |
| 左边距=minX（改则整体平移、字宽不变）；右边距=advance−maxX（仅改字宽） | `model.setLeftSideBearing/setRightSideBearing` |
| 编辑/缩放/样句/导出共用已确认版本；撤销恢复段身份与边距 | `src/core/project.ts`、`useWorkbench.ts` |
| 小字号与放大预览的孔/边缘/求值工作量可检查 | `SamplePanel` + `CheckPanel`①② |
| 保存再开不改变填充或曲线 | IndexedDB 结构化克隆（真实曲线原样落盘） |
| 导出 SVG 真实曲线 + 工程文件 | `src/core/svg.ts`、`src/core/storage.ts` |
| 母版准入：轮廓数/同层段数/嵌套与绕向/无自交/不接触不相交 | `interp/admission.ts` + `interp/intersect.ts` + `interp/topology.ts` |
| 最外层先配对、孔只在已配对父轮廓子集合内排列、循环起点、不倒转 | `interp/matching.ts`（嵌套森林记忆化递归） |
| 平方距离代价、最低代价、平局按身份与位移序裁决 | `interp/loop.sequenceCostSq` + `matching` 平局裁决 |
| 下界分支剪枝、展开/剪枝工作、预算用尽只保留未证最优候选 | `matching.assignBranchBound` + `MatchStats` |
| 锁定轮廓/起点、锁错孔拦截、撤销锁定 | `interp/session.ts`、`admission.validateLocks`、`LockEditor` |
| 确认后纯线性插值（点/控制点/字宽）、不修孔 | `interp/interpolate.interpolateGlyph` |
| 每个 t 检查零面积/自交/接触/孔嵌套，合法才导出；未计算 t 不标已验证 | `validateIntermediate` + `session.canExportAt` 验证簿 |
| 拖滑杆联动对应线/中间轮廓/样句，旧 t 异步结果不覆盖新 t | `useInterpSession`（`asyncGate`）、`MasterOverlaySvg` |
| 三孔双打乱/段数不等/中间相交/自交/保存恢复可执行样例 | `interp/sampleMasters.ts` + `interp/interp.test.ts` |

### 内置几何字样

启动即载入 4 个字样（`src/core/samples.ts`，1000 单位字身、基线 y=0）：

- `O` 圆环：外框逆时针 CCW + 内框顺时针 CW，默认带孔；
- `■` 实心方框：单 CCW 直线环（直线段控制点为中点）；
- `◇` 曲线菱形：控制点外推到端点包围盒之外，用于验证真实极值决定边界；
- `8` 双环相叠：两个部分重叠的 CCW 圆，验证重叠区 non-zero 仍填充。

圆弧用 4 段二次贝塞尔近似，控制系数 q = √2 − 0.5 ≈ 0.9142，使每段中点精确落在圆弧上。

## 两种光栅化策略

- **直接法 `direct`**：帧首把每条二次段在 y 极值处切成 y 单调片（切触一分为二），每个像素行对命中的单调片解 `B(t).y = y` 的二次方程。求根每行重复进行，不缓存跨字号几何。工作量指标 = 求根调用次数。
- **折线法 `flat`**：de Casteljau 递归细分，二次曲线到弦的最大偏差有解析值 `0.5·|C−M|`（恰在 t=0.5），并额外采样 t=0.25/0.5/0.75 复核；偏差 ≤0.25px 才停止。折线几何只在当前字号有效，**放大后以新缩放重新细分**。工作量指标 = 边区间判定次数。

两者都用同一套半开区间扫描线：有向边仅在 `min(y) ≤ 扫描y < max(y)` 命中，端点/极值行不重复计数；切触点两片贡献一正一负互相抵消。`CheckPanel` 并排放出两套掩码与工作量，并断言差异（若有）只出现在轮廓边缘像素。

### 拓扑保持与“未完成”标记

`checkTopology` 用**对原始曲线直接求根**作为真值，校验折线的：① 每轮廓面积符号与面积比（窄孔塌缩会被抓住）；② 轮廓间嵌套关系。
`CheckPanel` 在 0.25px 不满足时自动收紧到 0.125/0.0625/0.03 继续细分；深度上限（24）耗尽仍不达标则明确显示“未完成”，不会静默通过。

## 双母版配对与中间字重插值（「母版插值」标签页）

同一字的细体与粗体虽然都有完整轮廓，却**不能直接按数组下标插值**：一个母版从孔的上端起笔、另一个从下端起笔，中间字重可能翻成蝴蝶结。本功能先配对、后插值，核心代码全部在 `src/core/interp/`（纯逻辑、无 DOM，可单测）。

### 准入门槛（任一不满足即拒绝配对，`admission.ts`）

只接受同时满足下列条件的一对母版，并逐条给出原因：

1. 两母版**轮廓数量相同**，每个轮廓闭合且非零面积；
2. **对应层轮廓二次段数可等量配对**（同嵌套深度的段数多重集一致）；
3. **每层嵌套关系与绕向一致**（同深度轮廓数一致、绕向多重集一致、外 CCW 内 CW 交替）；
4. 各轮廓**自身无自交**，且轮廓之间**彼此不接触、不相交**（对真实二次曲线自适应细分判定，非端点近似）；
5. 每个轮廓仍是独立封闭环，不依赖组合字/布尔运算。

### 配对搜索（`matching.ts`）

- **最外层轮廓先配对**；孔只在「已配对父轮廓」的子轮廓集合内排列——基于嵌套森林的记忆化递归 `subtreeCost(Li,Bj)` 天然保证该作用域。
- 同层做轮廓**排列**，每个候选轮廓对再做**循环起点移动**（rotation）；**方向永不倒转**，只循环位移。
- **匹配代价** = 对应端点及控制点欧氏距离平方的总和；用**分配问题下界分支剪枝**（先算可用下界，再剪去无望分支），受**节点预算**约束；另提供完整**穷举**参考实现，测试断言两者解键与总代价一致。
- **平局裁决**：完整解按「细体来源轮廓身份序 → 粗体来源轮廓身份序 → 循环位移序」字典序取最小，结果唯一可复现。
- **预算用尽**：只保留当前候选与「未证最优」状态（`reason=budget-exhausted`、`provenOptimal=false`），会话层禁止确认，**不允许用尚未确认的映射发布**。

### 锁定（`session.ts` + `LockEditor`）

- 设计者可锁定部分轮廓对应，可选再锁定起点位移，其余自动配对；锁定变更会使已确认映射与验证簿失效，并进入可撤销栈（「撤销锁定」）。
- 锁错孔（跨嵌套深度）、段数不等、同一轮廓被重复锁定都会被 `validateLocks` 即时拦下；锁冲突的搜索返回 `lock-conflict`，无完整映射。

### 纯线性插值与逐 t 校验（`interpolate.ts`）

- 映射确认后，参数 `t∈[0,1]`，**全部对应点** `P(t)=(1-t)P细 + tP粗`，控制点、端点、**字宽 advance** 同法插值；**插完后绝不强行修孔**。
- 每个被请求的 `t` 都独立检查**零面积、自交、轮廓接触、轮廓相交、孔嵌套（父子包含 + 绕向交替）**，合法才可导出。
- **只检查两个端点不代表整个区间安全，未计算的 t 不标成已验证**：验证簿按实际计算过的 `t` 逐条记账，导出许可逐 `t` 查簿。
- 拖滑杆联动**母版对应线、中间轮廓与样句**；异步校验带**过期门**（`asyncGate`），旧 `t` 的异步结果不能覆盖新 `t`。

### 可执行示例（`sampleMasters.ts`，界面顶部一键载入）

| 场景 | 构造 | 预期结论 |
| --- | --- | --- |
| 三孔双打乱 | 两母版各 1 外框 + 3 个同段数内孔；粗体孔顺序打乱为 C,A,B，三孔起点分别旋转 90°/180°/270°，外框起点旋转 45° | 双双通过准入；搜索恢复出孔映射（粗数组位置 A→2、B→3、C→1）与位移（A/B/C 的 shift=1/2/3），显示总代价与展开工作 |
| 段数不等 | 粗体 B 孔细分为 8 段，细体为 4 段 | 准入拒绝，给出「深度 1 段数无法等量配对」原因 |
| 端点合法·中间相交 | 两环用 8 段/4 段强制配对身份，圆心轨迹在中点横交 | t=0、t=1 合法，**t=0.5 检出轮廓相交**（端点合法不代表整段安全） |
| 母版自交 | 蝴蝶结四边形 | 准入拒绝（轮廓自交） |

> 关于「中间相交」示例的原理：若两环段数相同，最低代价配对会自动交换轮廓身份、让每个轮廓走最短路径而不相交——这正说明必须先配对、不能按下标插值。示例因此用段数差异（8↔8、4↔4）固定身份，才能构造出端点合法而中间横交的可执行样例。

### 持久化

插值会话（母版几何、锁定与撤销栈、已确认映射、验证簿、预算、当前 t）以 JSON 安全快照存入 IndexedDB 对象库 `interpSessions`（DB 升级到 v2，旧 `projects` 库平滑兼容）；未证最优的 `pending` 候选不入库。也可导出/导入会话 JSON，重新打开后映射与验证结论保持不变。

## 验证记录（实际执行过的验证）

以下命令均在本容器内实际执行：

1. **类型检查**：`./node_modules/.bin/tsc -b` 通过，无错误（`strict` + `noUncheckedIndexedAccess`）。
2. **单元测试**：`npm test` → **3 个测试文件、56 个用例全部通过**。除原有 26 例外，新增 `src/core/interp/interp.test.ts`（29 例）与 1 例插值组件 SSR 冒烟，覆盖：
   - 三孔母版外 CCW/三孔 CW、嵌套森林、点在孔内、双双通过准入；粗体孔顺序确被打乱并被搜索恢复（位置 A→2/B→3/C→1，位移 1/2/3）；
   - **分支限界与穷举给出相同规范解键与总代价**；总代价可按 shift 独立复核；每个采用的 shift 都是该轮廓对最小值；重复运行结果确定；
   - 分支限界真实使用下界并剪枝（实测三孔：展开 4 节点/剪枝 3 次/下界求值 11 次，穷举展开 11 节点）；
   - 锁错孔（跨深度）、重复锁定、锁冲突 `lock-conflict`、正确锁定强制 shift、**撤销锁定使确认映射与验证簿作废**；
   - **预算 1 → `budget-exhausted`、未证最优、会话层禁止确认**；充足预算 → `optimal` 可确认；
   - t=0 还原细体、t=1 还原粗体（坐标+字宽）、t=0.5 精确中点、全程绕向不倒转且孔嵌套保持、对应线数量正确；
   - **端点合法而中间相交：t=0/1 合法、t=0.5 检出轮廓相交**；空/未确认映射禁止插值；
   - 验证簿：未计算 t 不可导出、合法登记后可导出、非法 t 拦截、同 t 覆盖、**保存/恢复往返**保留锁定/确认映射/验证簿且 pending 不入库；异步过期门旧令牌失效。
3. **生产构建**：`npm run build` 成功，63 模块，产出 `dist/`（JS 225KB / gzip 76KB）。
4. **开发服务器冒烟**：`vite` 启动后 `/`、`/src/App.tsx`、`InterpPanel.tsx`、`useInterpSession.ts`、`core/interp/matching.ts` 均返回 HTTP 200。
5. **React 渲染冒烟**：`react-dom/server` 渲染 `GlyphSvg`/`SampleLine`/`MasterOverlaySvg`，断言真实 `Q` 路径、`fill-rule="nonzero"`、双母版双路径与 32 条对应线（4 例）。
6. **导出物人工核对**：实际打印导出 SVG，确认使用 `matrix(1 0 0 -1 …)` 与 Canvas 同向翻转、路径为真实 Q 曲线；曲线菱形真实包围盒（如 maxX≈866.23）确实超出端点包围盒（860）。

> 未执行：容器内无浏览器/Docker 守护进程，因此未做真实浏览器像素截图与 `docker build`；Canvas/IDB 相关逻辑由核心模块单测与 SSR 冒烟覆盖，Dockerfile 的构建步骤与已验证的 `npm run build` 完全一致。

## 目录结构

```
src/
  core/            纯逻辑层（无 React，可单测）
    geometry.ts    二次贝塞尔、包围盒、Green 面积、绕向、闭合、拆分/合并
    transform.ts   y 向上设计空间 → 屏幕/SVG 的统一轴向变换
    flatten.ts     0.25px 误差自适应折线细分
    rasterize.ts   non-zero 扫描线（直接法/折线法）、半开区间、拓扑校验
    model.ts       稳定 id 的编辑操作、度量、发布校验
    samples.ts     内置几何字样
    project.ts     工程、草稿/已确认版本、撤销重做
    storage.ts     IndexedDB（projects + interpSessions）与 JSON 导入导出
    svg.ts         真实曲线 SVG 导出
    canvasRender.ts Canvas 矢量/折线/掩码/控制柄绘制
    interp/        双母版配对与插值（本特性，纯逻辑）
      loop.ts          循环有序几何环、循环位移、序列平方距离
      intersect.ts     二次曲线自适应细分求交、自交/接触/相交判定
      topology.ts      设计空间点在环内、嵌套森林、深度与绕向一致性
      admission.ts     母版准入门槛与锁定校验
      matching.ts      记忆化递归 + 分配下界分支限界（含穷举参考、预算、平局裁决）
      interpolate.ts   纯线性插值、逐 t 合法性校验、对应线、异步过期门
      session.ts       会话状态机、锁定撤销、验证簿、导出许可、快照
      sampleMasters.ts 三孔双打乱/段数不等/中间相交/自交 四套可执行示例
      interp.test.ts   插值核心 29 例
  components/       React UI（编辑画布、字形列表、度量、样句、自检、导出）
    interp/        母版插值工作台（InterpPanel / LockEditor / MasterOverlaySvg）
  hooks/useWorkbench.ts      全局状态与动作
  hooks/useInterpSession.ts  插值会话编排（搜索、异步校验过期门、持久化）
```
