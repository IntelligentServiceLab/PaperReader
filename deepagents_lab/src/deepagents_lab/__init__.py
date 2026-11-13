"""论文精读项目的业务代码包。"""


def main() -> None:
    """保留原命令入口，转到 PDF 导入命令。"""
    from .import_pdf import main as import_main

    import_main()
