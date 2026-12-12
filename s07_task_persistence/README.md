# s07：单 Agent 任务持久化练习

目标：不看 `learn-claude-code` 参考实现，独立写出一个最小任务系统。

## 你要实现的机制

1. `Task` 数据结构：`id`、`description`、`status`、`blocked_by`、`result`。
2. `TaskStore.save()`：把任务写入 JSON 文件，并保证目录存在。
3. `TaskStore.load()`：进程重启后从 JSON 恢复任务。
4. `TaskStore.can_start(task_id)`：只有任务存在、状态是 `pending`、且所有依赖已完成时才能启动。
5. `TaskStore.mark_done()`：记录结果并解除后继任务的阻塞。

## 约束

- 只使用 Python 标准库。
- 不要把 `Task` 对象直接用 `pickle` 保存；文件必须是人可读的 JSON。
- `blocked_by` 保存依赖任务 ID，而不是嵌套完整对象。
- 缺失依赖、重复任务 ID、未知任务 ID 都要显式报错或返回明确的失败结果。
- 写文件时采用临时文件再替换，避免进程中断留下半个 JSON。

## 建议顺序

1. 先完成 `Task.from_dict()` / `to_dict()`。
2. 再完成 `TaskStore.save()` / `load()`。
3. 最后写 `can_start()` 和 `mark_done()`。
4. 运行测试；每次只修一个失败用例。

## 运行

在本目录执行：

```text
python -m unittest -v
```

先不要打开任何参考项目。完成后再回答三个问题：

1. 为什么 `can_start()` 需要同时检查任务状态和依赖状态？
2. 如果保存过程中进程崩溃，哪一步能避免破坏旧文件？
3. 为什么依赖只存 ID，不直接存嵌套对象？
