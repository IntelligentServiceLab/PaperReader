"""从已保存的 MinerU 解析结果构建带来源信息的正文父子块。"""

from langchain_core.documents import Document
from langchain_core.stores import InMemoryStore
from langchain_text_splitters import RecursiveCharacterTextSplitter


from .mineru import MinerUDocument


# PARENT_MAX_CHARS 和 CHILD_MAX_CHARS 都以 Python len() 的字符数计，
# 不是模型 token 数。父块的上限包含拼接正文片段时添加的空行。
PARENT_MAX_CHARS = 2500
CHILD_MAX_CHARS = 800
PARENT_SEPARATOR = "\n\n"


def build_parent_child(
    result: MinerUDocument, paper_id: str
) -> tuple[InMemoryStore, list[Document]]:
    """保留章节边界，构建限长父块与可回查原文的子块。

    参数：
        result：从官方结果加载的文档，正文来自 content_list，页码从 1 开始。
        paper_id：论文标识，用于区分本次构建生成的父块和子块。

    返回：
        按 parent_id 保存的父块，以及按原文顺序排列的子块列表。
        父块 ID 只在本次构建中使用；子块 ID 不承诺跨解析或切分配置稳定。
    """
    # separators 是 LangChain 优先尝试的文本边界；找不到合适边界时按字符切。
    separators = ["\n\n", "\n", "。", " ", ""]
    # parent_splitter 只拆单个超过父块上限的 MinerU 正文块。
    # 多个普通块能否放在同一个父块里，由下方的暂存长度检查决定。
    parent_splitter = RecursiveCharacterTextSplitter(
        chunk_size=PARENT_MAX_CHARS,
        chunk_overlap=0,
        separators=separators,
    )
    # child_splitter 在整个父块内沿自然边界切分，可以跨相邻的来源片段。
    # 暂时不重叠，并保留分隔符和首尾空白，使子块能按顺序拼回父块正文。
    child_splitter = RecursiveCharacterTextSplitter(
        chunk_size=CHILD_MAX_CHARS,
        chunk_overlap=0,
        separators=separators,
        keep_separator="start",
        strip_whitespace=False,
    )

    # parents 以父块 ID 保存 Document；children 按正文顺序收集待索引的子块。
    parents = InMemoryStore()
    children: list[Document] = []
    # pending 是当前父块暂存区，每一项是 (正文片段, 来源元数据)。
    pending: list[tuple[str, dict]] = []
    # pending_chars 记录暂存区拼接后的长度，包含片段之间的分隔符。
    pending_chars = 0
    # section 是当前章节标题；首个章节前使用「篇首正文」作为标签。
    section = "篇首正文"
    # parent_count 是已保存的非空父块数，用于给下一个父块编号。
    parent_count = 0

    def flush() -> None:
        """保存暂存区的父块并切出它的子块，然后清空暂存区，不切换章节。"""
        nonlocal parent_count, pending_chars
        if not pending:
            return

        parent_count += 1
        # parent_id 是父块存储的键，也是所有所属子块回查父块的键。
        parent_id = f"{paper_id}:parent:{parent_count}"
        # text 是暂存的正文片段，source 是它的来源块 ID 和从 1 开始的 PDF 页码。
        # parent 用与长度检查相同的分隔符拼正文，保留覆盖的页码和来源块 ID。
        parent = Document(
            page_content=PARENT_SEPARATOR.join(text for text, _ in pending),
            metadata={
                "paper_id": paper_id,
                "section": section,
                "pdf_pages": sorted({source["pdf_page"] for _, source in pending}),
                "source_block_ids": [source["source_block_id"] for _, source in pending],
            },
        )
        parents.mset([(parent_id, parent)])

        # source_spans 记录各来源片段在父块正文中的区间：
        # (起点, 终点, 来源元数据)。偏移从 0 开始，区间含起点、不含终点。
        source_spans: list[tuple[int, int, dict]] = []

        # source_start 是当前来源片段在父块中的起点。
        source_start = 0
        for text, source in pending:
            # text 是已放入父块的正文片段；source 含其原始块 ID 和 PDF 页码。
            # source_end 是片段结束位置，不含下一段前额外插入的空行。
            source_end = source_start + len(text)
            source_spans.append((source_start, source_end, source))
            source_start = source_end + len(PARENT_SEPARATOR)

        # child_texts 是按顺序切出来的子块正文。分隔符和空白都应该保留，
        # 否则下一步不能用累计长度定位来源，宁可报错也不返回错误页码。
        child_texts = child_splitter.split_text(parent.page_content)
        if "".join(child_texts) != parent.page_content:
            raise RuntimeError("子块无法按顺序拼回父块，不能可靠定位来源。")

        # child_start 是当前子块在父块正文中的起点。
        child_start = 0
        for child_index, child_text in enumerate(child_texts):
            # child_index 是父块内从 0 开始的序号；child_text 是这条子块的正文。
            # child_end 是子块终点，也不包含该位置上的字符。
            child_end = child_start + len(child_text)

            # child_sources 只收录与子块正文区间有实际交集的来源。
            # span_start、span_end 是一个来源片段的区间；source 是它的元数据。
            child_sources = [
                source.copy()
                for span_start, span_end, source in source_spans
                if span_start < child_end and child_start < span_end
            ]

            # 即使这一片只有空白，游标也必须先向前移动；空白不进入索引。
            child_start = child_end
            if not child_text.strip():
                continue

            # child_id 由父块 ID 和父块内序号组成，两路索引共享此值。
            # pdf_pages 是该子块覆盖的 PDF 页，从 1 开始，不是整节页码。
            child_id = f"{parent_id}:child:{child_index}"
            pdf_pages = sorted({source["pdf_page"] for source in child_sources})
            children.append(Document(
                page_content=child_text,
                metadata={
                    "paper_id": paper_id,
                    "parent_id": parent_id,
                    "child_id": child_id,
                    "section": section,
                    "pdf_pages": pdf_pages,
                    "sources": child_sources,
                },
            ))

        pending.clear()
        pending_chars = 0

    for index, block in enumerate(result.blocks):
        if block["type"] != "text":
            continue
        markdown = block.get("text", "").strip()
        if not markdown:
            continue
        if block.get("text_level", 0) > 0:
            flush()
            section = markdown
        else:
            source = result.source(index)
            # parts 是准备加入父块的片段列表；普通正文块原样作为一个片段。
            parts = (
                [markdown]
                if len(markdown) <= PARENT_MAX_CHARS
                else parent_splitter.split_text(markdown)
            )
            # part 是当前待加入的片段。放不下时只换父块，不换章节。
            for part in parts:
                # separator_chars 是本次追加需要的分隔符长度，空父块不加分隔符。
                separator_chars = len(PARENT_SEPARATOR) if pending else 0
                if pending_chars + separator_chars + len(part) > PARENT_MAX_CHARS:
                    flush()
                    separator_chars = 0

                pending.append((part, source))
                pending_chars += separator_chars + len(part)

    # 最后一节后面不一定有标题，所以循环结束时要提交最后一个父块。
    flush()
    return parents, children



def attach_object_children(
    result: MinerUDocument,
    parents: InMemoryStore,
    object_children: list[Document],
) -> None:
    """按原始阅读位置关联对象子块；落空时退化为同章节最近父块。

    参数：
        result：构建正文父块时使用的同一份 MinerU 解析结果。
        parents：按 parent_id 保存的正文父块存储。
        object_children：图、表、公式子块；sources 中 role 为 object 的项
            才参与归属判断。
    """
    # positions 用原始块 ID 查阅读位置，元组依次是 PDF 页码（从 1 起）、扁平下标（从 0 起）。
    positions: dict[str, tuple[int, int]] = {}
    block_sections: dict[str, str] = {}
    current_section = "篇首正文"
    for index, block in enumerate(result.blocks):
        if block.get("type") == "text" and block.get("text_level", 0) > 0:
            heading = (block.get("text") or "").strip()
            if heading:
                current_section = heading
        block_id = result.block_id(index)
        positions[block_id] = (block["page_idx"] + 1, index)
        block_sections[block_id] = current_section

    # ranges 保存正文的首尾位置；members 是本次构建挂入对象后的成员列表。
    parent_ids = list(parents.yield_keys())
    parent_docs = parents.mget(parent_ids)
    ranges: dict[str, tuple[tuple[int, int], tuple[int, int]]] = {}
    parent_sections: dict[str, str] = {}
    members: dict[str, list[str]] = {parent_id: [] for parent_id in parent_ids}
    for parent_id, parent in zip(parent_ids, parent_docs, strict=True):
        if parent is None:
            raise KeyError(f"找不到父块：{parent_id}")
        locations = [positions[block_id] for block_id in parent.metadata["source_block_ids"]]
        if locations:
            ranges[parent_id] = (min(locations), max(locations))
            parent_sections[parent_id] = parent.metadata.get("section", "")

    for child in object_children:
        # sources 只取对象本体，不让题注、组截图范围或同页邻居决定归属。
        child.metadata["parent_id"] = None
        sources = [source for source in child.metadata["sources"] if source["role"] == "object"]
        locations = [positions.get(source["source_block_id"]) for source in sources]
        if not locations or any(
            location is None or location[0] != source["pdf_page"]
            for location, source in zip(locations, sources, strict=True)
        ):
            continue

        obj_start, obj_end = min(locations), max(locations)
        # 优先归属完整覆盖该对象的唯一父块。
        matches = [
            parent_id for parent_id, (start, end) in ranges.items()
            if start <= obj_start and obj_end <= end
        ]
        if len(matches) == 1:
            parent_id = matches[0]
        else:
            # 落在章节首尾或父块边界时，退化为同章节内阅读下标距离最近的父块。
            obj_section = block_sections.get(sources[0]["source_block_id"])
            # 筛出同章节的父块
            same_section = [
                pid for pid in ranges
                if parent_sections.get(pid) == obj_section
            ]
            if not same_section:
                continue
            parent_id = min(
                same_section,
                key=lambda pid: max(0, ranges[pid][0][1] - obj_end[1], obj_start[1] - ranges[pid][1][1]),
            )

        child.metadata["parent_id"] = parent_id
        members[parent_id].append(child.metadata["child_id"])

    for parent_id, parent in zip(parent_ids, parent_docs, strict=True):
        parent.metadata["object_child_ids"] = members[parent_id]
        parents.mset([(parent_id, parent)])
