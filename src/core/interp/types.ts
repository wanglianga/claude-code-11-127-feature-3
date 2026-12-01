/**
 * types.ts —— 双母版插值的共享数据类型。
 *
 * 两个母版分别称为 light（细体）与 bold（粗体）；映射只允许
 * “同层轮廓排列 + 循环移动起点”，方向永不倒转。
 */

import type { Glyph } from '../geometry';

export type MasterSide = 'light' | 'bold';

/**
 * 单条轮廓配对。
 * shift 表示粗轮廓相对细轮廓的循环位移：
 *   粗轮廓 anchor/control 的下标 i 对齐细轮廓下标 (i + shift) mod n。
 * 即配对时把粗轮廓循环右移 shift 位后与细轮廓同下标对应。
 */
export interface ContourMatch {
  lightContourId: string;
  boldContourId: string;
  /** 循环位移（0..n-1），只移动起点，不倒转方向 */
  shift: number;
  /** 二次段数（两轮廓必须相等） */
  n: number;
  /** 该轮廓对的代价：对应端点与控制点欧氏距离平方之和 */
  cost: number;
}

export interface MatchSolution {
  matches: ContourMatch[];
  totalCost: number;
  /** 是否已证明为全局最低代价；预算用尽时为 false */
  provenOptimal: boolean;
  /** 终止原因 */
  reason: 'optimal' | 'budget-exhausted' | 'infeasible' | 'invalid-masters' | 'lock-conflict';
  /** 人类可读说明（含未证最优时的保留状态） */
  message: string;
}

/** 设计者锁定的轮廓对应（可附带锁定起点位移；不附带则起点仍参与循环搜索） */
export interface LockedPair {
  lightContourId: string;
  boldContourId: string;
  /** 锁定起点对应时给定位移；null 表示只锁轮廓、起点仍自动循环 */
  shift: number | null;
}

export interface MasterPair {
  light: Glyph;
  bold: Glyph;
}
