//! MC纹理绘制器 —— 库入口。
//!
//! 作者:黑山大叔
//! 主页:https://space.bilibili.com/19428259
//! github:https://github.com/heiheids
//!
//! 所有能力都以模块形式公开，二进制入口与集成测试共用同一份实现。

pub mod assets;
pub mod baker;
pub mod config;
pub mod export_batch;
pub mod filedialog;
pub mod history;
pub mod http;
pub mod inflate;
pub mod json;
pub mod jsonmodel;
pub mod models;
pub mod mods;
pub mod open_source;
pub mod pack;
pub mod routes;
pub mod single_instance;
pub mod routes_ext;
pub mod zip;
pub mod writeback;
pub mod zipwrite;

/// 构建指纹（编译时间），用于区分新旧构建，避免旧进程挡住新版本。
pub const BUILD_ID: &str = env!("MOBTEX_BUILD_ID");

/// 工程版本号，界面上用于显示。
pub const VERSION: &str = env!("CARGO_PKG_VERSION");








