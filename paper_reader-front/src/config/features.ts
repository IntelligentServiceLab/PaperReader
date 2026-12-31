/**
 * 官网介绍首页（/ 与 /home）开放开关（默认关闭）。
 * 后续准备开放官网时，在构建环境设置 VITE_ENABLE_LANDING=true 即可无改动启用。
 */
export const ENABLE_LANDING_PAGE = import.meta.env.VITE_ENABLE_LANDING === 'true';
