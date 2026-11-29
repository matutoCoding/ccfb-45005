# 石窟造像风化多期点云比对系统

浏览器内运行的石窟造像风化比对平台：**TypeScript + WebGPU + IndexedDB**，无需后端服务。
支持多期点云配准、法向距离差异分析、部位体积损失、病害标注、全年日照模拟、剖面轮廓与报告导出。

## 快速开始

```bash
npm install
npm run dev        # 开发服务器（默认 http://127.0.0.1:5173）
npm test           # 单元 + 集成测试（Vitest）
npm run build      # 类型检查 + 生产构建
```

打开后在「洞窟」页点击 **一键生成演示数据集**，会程序化生成一尊约 1.2m 坐佛的三期点云：

| 期次 | 内容 | 扫描错位（真值） |
|---|---|---|
| 一期 | 基准，无剥落 | 无 |
| 二期 | 3 处高斯剥落坑（最深 12mm）+ 1.2mm 均匀风化 | 旋转 ±1.5°、平移 ±12mm |
| 三期 | 6 处剥落（最深 20mm）+ 2.4mm 均匀风化 | 旋转 ±1.4°、平移 ±11mm |

## 推荐操作流程

1. **洞窟页**：生成演示数据（或手动建档）
2. **扫描期次页**：查看三期点云，调颜色模式/点尺寸/绘制预算
3. **配准页**：① 标记点粗配准（Kabsch）→ ② ICP 精配准（point-to-plane），勾选稳定分区
4. **差异分析页**：计算法向距离场，蓝=剥落/红=堆积，查看直方图与各部位体积损失
5. **病害标注页**：起甲/酥碱/裂隙/剥落分类标注，挂现场照片
6. **光照模拟页**：按洞窟朝向算全年日照时长，与风化场做相关性分析
7. **剖面页**：任意平面剖切，SVG 叠加两期轮廓线
8. **报告页**：截图 + 统计表 + 多期趋势曲线，导出独立 HTML 报告

## 核心精度指标

配准精度以**点到面（法向）残差 RMS** 为准（行业通用度量，CloudCompare 同理），
不受两期独立采样的切向点距错位影响。测试结果（80k 点、0.35mm 扫描噪声）：

```
✓ 稳定区法向残差 RMS 0.80 mm（目标 < 1mm）
✓ 残差中位数 0.38 mm，P95 < 1.5 mm
✓ 已知刚体变换下 Kabsch 残差 ≈ 0
✓ 剥落符号/量级与人为高斯坑深度一致
```

> 说明：欧氏最近邻距离在独立采样下受点距切向错位主导（点距 ~4mm 时约 3–6mm），
> 系统同时记录该值作为辅助对照，但不作为配准精度验收指标。

## 架构

```
src/
├── math/              纯 CPU 数学层（可单测，GPU 的参照实现）
│   ├── svd.ts         单侧 Jacobi SVD + 极分解（Kabsch 基础）
│   ├── kabsch.ts      标记点刚性配准
│   ├── icp.ts         point-to-plane ICP（6×6 正规方程 + 自适应阈值）
│   ├── normals.ts     PCA 局部法向估计
│   ├── spatial.ts     均匀网格最近邻 / 点距估计
│   ├── distances.ts   有向法向距离、统计、体积、分区、相关性
│   ├── solar.ts       NOAA 太阳轨迹 + 射线遮挡日照
│   ├── camera.ts      轨道相机 / lookAt / 屏幕射线
│   └── vec-mat.ts     vec3 / 列主序 mat4
├── gpu/
│   ├── caps.ts            WebGPU 能力探测
│   ├── shaders.ts         渲染 WGSL（色带/剖面/点尺寸）
│   ├── compute-wgsl.ts    compute 核（空间哈希最近邻、有向距离、刚体变换）
│   ├── webgpu-renderer.ts WebGPU 点云渲染器（自动分片）
│   ├── webgl2-renderer.ts WebGL2 后备渲染器（无 WebGPU 时）
│   ├── compute-backend.ts GPU/CPU 双后端，结果一致，自动回退
│   └── lod-manager.ts     八叉树屏幕误差 LOD 调度 + IDB 分块按需加载
├── octree/octree.ts   八叉树构建、体素降采样、自定义二进制分块（16B 对齐头）
├── io/                PLY（ascii/binary）与 LAS（1.2–1.4）解析
├── synthetic/         坐佛隐式几何（椭球并集 SDF）+ 三期采样器
├── db/                IndexedDB（idb）：实体仓库 + 分块 Blob + 媒体
├── services/          导入流水线、配准、差异分析、演示数据
├── state/             React Context + 单例 viewer store
├── components/        MainViewer、Nav、UI 套件
└── pages/             8 个功能页面
```

## 关键设计决策

- **双后端**：WebGPU 可用时渲染 + compute 都走 GPU；不可用时渲染回退 WebGL2、
  计算回退 CPU 参考实现，数学结果一致（`compute-backend.ts` 内自动切换）。
- **千万点 LOD**：导入即建八叉树，每节点存体素降采样 Blob；
  渲染按屏幕投影误差选层、受点数预算约束回退，分块 LRU 缓存。
- **存储**：IndexedDB 元数据（11 个实体 store）+ `blobs` 存点云分块和标量场，
  全部本地，无上传。
- **配准**：粗配准 Kabsch（SVD 极分解，含反射保护）；
  精配准 point-to-plane ICP，阈值随 RMS 自适应收缩，稳定区掩码可剔除剥落变化区。
- **差异符号约定**：`d = (a−b)·n_a`，负=表面后退（剥落），正=堆积。

## 浏览器要求

- 推荐 Chrome/Edge 113+（WebGPU 稳定版）
- 无 WebGPU 时自动降级 WebGL2，计算在 CPU 执行（数据量大时较慢，功能完整）

## 测试

```
tests/math.test.ts        Kabsch、ICP 精度、法向距离、八叉树序列化（5 项）
tests/integration.test.ts 三期全链路：配准→差异→体积→日照→剖面（1 项）
```
