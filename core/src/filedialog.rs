//! 原生文件对话框（Windows）：直接调用 comdlg32 的 GetOpenFileNameW。
//!
//! 不用任何第三方 crate：只声明所需的 Win32 符号与结构体。
//! 非 Windows 平台返回 None，由调用方退回「手输路径」。

/// 打开文件对话框；返回用户选择的绝对路径。
#[cfg(windows)]
pub fn pick_file(title: &str, filter: &str) -> Option<std::path::PathBuf> {
    use std::os::windows::ffi::OsStrExt;

    #[repr(C)]
    struct OpenFileNameW {
        l_struct_size: u32,
        hwnd_owner: *mut core::ffi::c_void,
        h_instance: *mut core::ffi::c_void,
        lpstr_filter: *const u16,
        lpstr_custom_filter: *const u16,
        n_max_cust_filter: u32,
        n_filter_index: u32,
        lpstr_file: *mut u16,
        n_max_file: u32,
        lpstr_file_title: *const u16,
        n_max_file_title: u32,
        lpstr_initial_dir: *const u16,
        lpstr_title: *const u16,
        flags: u32,
        n_file_offset: u16,
        n_file_extension: u16,
        lpstr_def_ext: *const u16,
        lpfn_hook: *mut core::ffi::c_void,
        lp_template_name: *const u16,
        pv_reserved: *mut core::ffi::c_void,
        dw_reserved: u32,
        flags_ex: u32,
    }

    #[link(name = "comdlg32")]
    unsafe extern "system" {
        fn GetOpenFileNameW(params: *mut OpenFileNameW) -> i32;
    }

    fn wide(s: &str) -> Vec<u16> {
        std::ffi::OsStr::new(s).encode_wide().chain(std::iter::once(0)).collect()
    }

    const OFN_FILEMUSTEXIST: u32 = 0x0000_1000;
    const OFN_PATHMUSTEXIST: u32 = 0x0000_0800;
    const OFN_EXPLORER: u32 = 0x0008_0000;
    const OFN_NOCHANGEDIR: u32 = 0x0000_0008;

    let mut buffer = [0u16; 1024];
    let filter_w: Vec<u16> = filter.encode_utf16().chain(std::iter::once(0)).chain(std::iter::once(0)).collect();
    let title_w = wide(title);

    let mut ofn = OpenFileNameW {
        l_struct_size: std::mem::size_of::<OpenFileNameW>() as u32,
        hwnd_owner: std::ptr::null_mut(),
        h_instance: std::ptr::null_mut(),
        lpstr_filter: filter_w.as_ptr(),
        lpstr_custom_filter: std::ptr::null(),
        n_max_cust_filter: 0,
        n_filter_index: 0,
        lpstr_file: buffer.as_mut_ptr(),
        n_max_file: buffer.len() as u32,
        lpstr_file_title: std::ptr::null(),
        n_max_file_title: 0,
        lpstr_initial_dir: std::ptr::null(),
        lpstr_title: title_w.as_ptr(),
        flags: OFN_FILEMUSTEXIST | OFN_PATHMUSTEXIST | OFN_EXPLORER | OFN_NOCHANGEDIR,
        n_file_offset: 0,
        n_file_extension: 0,
        lpstr_def_ext: std::ptr::null(),
        lpfn_hook: std::ptr::null_mut(),
        lp_template_name: std::ptr::null(),
        pv_reserved: std::ptr::null_mut(),
        dw_reserved: 0,
        flags_ex: 0,
    };

    let ok = unsafe { GetOpenFileNameW(&mut ofn) };
    if ok == 0 {
        return None;
    }
    let len = buffer.iter().position(|&c| c == 0).unwrap_or(0);
    let text = String::from_utf16_lossy(&buffer[..len]);
    if text.is_empty() {
        None
    } else {
        Some(std::path::PathBuf::from(text))
    }
}

#[cfg(not(windows))]
pub fn pick_file(_title: &str, _filter: &str) -> Option<std::path::PathBuf> {
    None
}

/// 保存文件对话框（GetSaveFileNameW）；返回用户选择的绝对路径。
///
/// `suggested` 作为默认文件名预填，`filter` 形如 `"PNG 图片\0*.png\0"`。
/// 与打开对话框一样只用 comdlg32，不引入第三方 crate。
#[cfg(windows)]
pub fn save_file(title: &str, filter: &str, suggested: &str) -> Option<std::path::PathBuf> {
    use std::os::windows::ffi::OsStrExt;

    #[repr(C)]
    struct OpenFileNameW {
        l_struct_size: u32,
        hwnd_owner: *mut core::ffi::c_void,
        h_instance: *mut core::ffi::c_void,
        lpstr_filter: *const u16,
        lpstr_custom_filter: *const u16,
        n_max_cust_filter: u32,
        n_filter_index: u32,
        lpstr_file: *mut u16,
        n_max_file: u32,
        lpstr_file_title: *const u16,
        n_max_file_title: u32,
        lpstr_initial_dir: *const u16,
        lpstr_title: *const u16,
        flags: u32,
        n_file_offset: u16,
        n_file_extension: u16,
        lpstr_def_ext: *const u16,
        lpfn_hook: *mut core::ffi::c_void,
        lp_template_name: *const u16,
        pv_reserved: *mut core::ffi::c_void,
        dw_reserved: u32,
        flags_ex: u32,
    }

    // comdlg32 里打开与保存是同一个结构体、两个入口
    #[link(name = "comdlg32")]
    unsafe extern "system" {
        #[link_name = "GetSaveFileNameW"]
        fn GetSaveFileNameW(params: *mut OpenFileNameW) -> i32;
    }

    fn wide(s: &str) -> Vec<u16> {
        std::ffi::OsStr::new(s).encode_wide().chain(std::iter::once(0)).collect()
    }

    const OFN_OVERWRITEPROMPT: u32 = 0x0000_0002;
    const OFN_PATHMUSTEXIST: u32 = 0x0000_0800;
    const OFN_EXPLORER: u32 = 0x0008_0000;
    const OFN_NOCHANGEDIR: u32 = 0x0000_0008;

    let mut buffer = [0u16; 1024];
    // 预填建议文件名
    for (i, c) in suggested.encode_utf16().take(buffer.len() - 1).enumerate() {
        buffer[i] = c;
    }

    let filter_w: Vec<u16> = filter.encode_utf16().chain(std::iter::once(0)).chain(std::iter::once(0)).collect();
    let title_w = wide(title);

    let mut ofn = OpenFileNameW {
        l_struct_size: std::mem::size_of::<OpenFileNameW>() as u32,
        hwnd_owner: std::ptr::null_mut(),
        h_instance: std::ptr::null_mut(),
        lpstr_filter: filter_w.as_ptr(),
        lpstr_custom_filter: std::ptr::null(),
        n_max_cust_filter: 0,
        n_filter_index: 0,
        lpstr_file: buffer.as_mut_ptr(),
        n_max_file: buffer.len() as u32,
        lpstr_file_title: std::ptr::null(),
        n_max_file_title: 0,
        lpstr_initial_dir: std::ptr::null(),
        lpstr_title: title_w.as_ptr(),
        flags: OFN_OVERWRITEPROMPT | OFN_PATHMUSTEXIST | OFN_EXPLORER | OFN_NOCHANGEDIR,
        n_file_offset: 0,
        n_file_extension: 0,
        lpstr_def_ext: std::ptr::null(),
        lpfn_hook: std::ptr::null_mut(),
        lp_template_name: std::ptr::null(),
        pv_reserved: std::ptr::null_mut(),
        dw_reserved: 0,
        flags_ex: 0,
    };

    let ok = unsafe { GetSaveFileNameW(&mut ofn) };
    if ok == 0 {
        return None;
    }
    let len = buffer.iter().position(|&c| c == 0).unwrap_or(0);
    let text = String::from_utf16_lossy(&buffer[..len]);
    if text.is_empty() {
        None
    } else {
        Some(std::path::PathBuf::from(text))
    }
}

#[cfg(not(windows))]
pub fn save_file(_title: &str, _filter: &str, _suggested: &str) -> Option<std::path::PathBuf> {
    None
}

#[cfg(test)]
mod tests {
    #[test]
    fn filter_string_is_double_nul_terminated() {
        // 对话框过滤器要求 "描述\0模式\0\0"，这里只验证拼接规则没写错
        let filter = "Jar 文件 (*.jar)\0*.jar\0";
        let encoded: Vec<u16> = filter.encode_utf16().chain(std::iter::once(0)).chain(std::iter::once(0)).collect();
        assert_eq!(encoded.last(), Some(&0));
        assert_eq!(encoded[encoded.len() - 2], 0);
    }

    #[test]
    fn save_filter_is_well_formed() {
        // 保存对话框同样要求双 NUL 结尾，否则 Windows 会读越界
        let filter = "PNG 图片\0*.png\0";
        let encoded: Vec<u16> = filter.encode_utf16().chain(std::iter::once(0)).chain(std::iter::once(0)).collect();
        assert_eq!(encoded.last(), Some(&0));
        assert_eq!(encoded[encoded.len() - 2], 0);
        assert!(encoded.len() > 4);
    }
}

/// 选择文件夹（Win32 SHBrowseForFolderW）；取消返回 None。
#[cfg(windows)]
pub fn pick_folder(title: &str, initial: &str) -> Option<std::path::PathBuf> {
    use std::os::windows::ffi::OsStrExt;

    #[repr(C)]
    struct BrowseInfoW {
        hwnd_owner: *mut core::ffi::c_void,
        pidl_root: *mut core::ffi::c_void,
        psz_display_name: *mut u16,
        lpsz_title: *const u16,
        ul_flags: u32,
        lpfn: *mut core::ffi::c_void,
        l_param: isize,
        i_image: i32,
    }

    #[link(name = "shell32")]
    unsafe extern "system" {
        fn SHBrowseForFolderW(bi: *mut BrowseInfoW) -> *mut core::ffi::c_void;
        fn SHGetPathFromIDListW(pidl: *mut core::ffi::c_void, path: *mut u16) -> i32;
    }
    #[link(name = "ole32")]
    unsafe extern "system" {
        fn CoTaskMemFree(p: *mut core::ffi::c_void);
    }

    fn wide(s: &str) -> Vec<u16> {
        std::ffi::OsStr::new(s).encode_wide().chain(std::iter::once(0)).collect()
    }

    const BIF_RETURNONLYFSDIRS: u32 = 0x0001;
    const BIF_NEWDIALOGSTYLE: u32 = 0x0040;
    const BIF_EDITBOX: u32 = 0x0010;

    let title_w = wide(title);
    let _ = initial; // 初始目录需要 pidl，这里从简：由对话框记住上次位置

    let mut bi = BrowseInfoW {
        hwnd_owner: std::ptr::null_mut(),
        pidl_root: std::ptr::null_mut(),
        psz_display_name: std::ptr::null_mut(),
        lpsz_title: title_w.as_ptr(),
        ul_flags: BIF_RETURNONLYFSDIRS | BIF_NEWDIALOGSTYLE | BIF_EDITBOX,
        lpfn: std::ptr::null_mut(),
        l_param: 0,
        i_image: 0,
    };

    unsafe {
        let pidl = SHBrowseForFolderW(&mut bi);
        if pidl.is_null() {
            return None;
        }
        let mut buf = [0u16; 1024];
        let ok = SHGetPathFromIDListW(pidl, buf.as_mut_ptr());
        CoTaskMemFree(pidl);
        if ok == 0 {
            return None;
        }
        let len = buf.iter().position(|&c| c == 0).unwrap_or(0);
        let text = String::from_utf16_lossy(&buf[..len]);
        if text.is_empty() { None } else { Some(std::path::PathBuf::from(text)) }
    }
}

#[cfg(not(windows))]
pub fn pick_folder(_title: &str, _initial: &str) -> Option<std::path::PathBuf> {
    None
}
