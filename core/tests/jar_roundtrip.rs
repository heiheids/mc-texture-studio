use std::path::Path;

fn jar_path() -> Option<std::path::PathBuf> {
    // 需要真实模组 jar 才能跑：设置 MOBTEX_TEST_JAR 后再执行
    // 返回 Option，没设环境变量就跳过这个测试
    let p = std::env::var("MOBTEX_TEST_JAR").ok()?;
    let p = Path::new(&p);
    if p.exists() { Some(p.to_path_buf()) } else { None }
}

#[test]
fn rewrite_real_mod_jar_keeps_every_entry() {
    let Some(jar) = jar_path() else { return };
    let src = mobtex::zip::ZipArchive::open(&jar).unwrap();
    let before = src.names().count();

    // 替换一条真实纹理，其余原样拷贝
    let target = "assets/jiangshidao/textures/entity/red.png";
    let original = src.read(target).unwrap();
    let rebuilt = mobtex::zipwrite::rewrite(&src, &[(target.to_string(), original.clone())]).unwrap();
    let out = mobtex::zip::ZipArchive::from_bytes(rebuilt).unwrap();

    assert_eq!(out.names().count(), before, "条目数必须不变");
    assert_eq!(out.read(target).unwrap(), original, "目标条目内容一致");
    // 抽一条其它条目比对，确认未被破坏
    let other = src.names().find(|n| n.ends_with(".class")).unwrap().clone();
    assert_eq!(out.read(&other).unwrap(), src.read(&other).unwrap(), "其它条目字节一致");
}
