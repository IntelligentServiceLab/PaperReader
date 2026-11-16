from deepagents_lab.question_plan import parse_question_plan


def main():
    # 手工样例只用于验证解析器。
    # 下一步由 LLM 根据用户问题、选区和对话生成这段内容。
    content = """
    {
      "tasks": [
        {
          "task_id": "t1",
          "question": "查找选中公式中 P2 和 P3 的定义",
          "evidence_needs": ["paper"]
        },
        {
          "task_id": "t2",
          "question": "结合变量定义解释该公式，并给出教学例子",
          "evidence_needs": ["paper", "background"]
        }
      ]
    }
    """

    plan = parse_question_plan(content)

    print("解析成功：")
    for task in plan.tasks:
        print(task.task_id, task.question, task.evidence_needs)

    invalid_content = """
    {
      "tasks": [
        {
          "task_id": "t1",
          "question": "解释这个公式",
          "evidence_needs": ["unknown"]
        }
      ]
    }
    """

    try:
        parse_question_plan(invalid_content)
    except ValueError as exc:
        print("\\n预期拒绝：", exc)
    else:
        raise AssertionError("解析器没有拒绝未知依据类型")


if __name__ == "__main__":
    main()