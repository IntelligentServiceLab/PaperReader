import sys

USAGE = "usage: wc [--lines] FILE"


def run(argv):
    show_lines = False
    paths = []
    for arg in argv:
        if arg == "--lines":
            show_lines = True
        else:
            paths.append(arg)
    if not paths:
        print(USAGE, file=sys.stderr)
        return 2
    with open(paths[0], encoding="utf-8") as f:
        text = f.read()
    if show_lines:
        print(len(text.splitlines()))
    else:
        print(len(text.split()))
    return 0


def main():
    return run(sys.argv[1:])


if __name__ == "__main__":
    sys.exit(main())
