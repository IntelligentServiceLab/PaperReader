package com.workbench.service;

import com.baomidou.mybatisplus.core.conditions.update.LambdaUpdateWrapper;
import com.baomidou.mybatisplus.core.toolkit.Wrappers;
import com.workbench.common.BizException;
import com.workbench.dto.BatchOrganizePapersRequest;
import com.workbench.dto.BatchOrganizePapersResp;
import com.workbench.dto.CollectionResp;
import com.workbench.dto.CreateCollectionRequest;
import com.workbench.dto.CreateTagRequest;
import com.workbench.dto.TagResp;
import com.workbench.dto.UpdateCollectionRequest;
import com.workbench.dto.UpdateTagRequest;
import com.workbench.entity.UserCollection;
import com.workbench.entity.UserCollectionPaperRel;
import com.workbench.entity.UserPaperTag;
import com.workbench.entity.UserPaperTagRel;
import com.workbench.mapper.UserCollectionMapper;
import com.workbench.mapper.UserCollectionPaperRelMapper;
import com.workbench.mapper.UserPaperTagMapper;
import com.workbench.mapper.UserPaperTagRelMapper;
import lombok.RequiredArgsConstructor;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.util.StringUtils;

import java.time.LocalDateTime;
import java.util.ArrayDeque;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Collection;
import java.util.Collections;
import java.util.Comparator;
import java.util.Deque;
import java.util.HashMap;
import java.util.HashSet;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Objects;
import java.util.Set;
import java.util.stream.Collectors;

/**
 * 个人论文库分类体系服务：多级合集文件夹（最多 3 层 + 防环）、彩色标签、单篇归类与单事务批量整理。
 */
@Service
@RequiredArgsConstructor
public class LibraryTaxonomyService {

    public static final int MAX_COLLECTION_DEPTH = 3;
    public static final int MAX_BATCH_ORGANIZE_SIZE = 100;
    public static final Set<String> ALLOWED_TAG_COLORS = Collections.unmodifiableSet(
            new HashSet<>(Arrays.asList("amber", "blue", "green", "purple", "rose", "slate"))
    );

    private final UserCollectionMapper userCollectionMapper;
    private final UserCollectionPaperRelMapper userCollectionPaperRelMapper;
    private final UserPaperTagMapper userPaperTagMapper;
    private final UserPaperTagRelMapper userPaperTagRelMapper;
    private final PaperService paperService;

    // ==================== 合集 CRUD ====================

    public List<CollectionResp> listCollections(Long userId) {
        List<UserCollection> collections = userCollectionMapper.selectList(
                Wrappers.<UserCollection>lambdaQuery()
                        .eq(UserCollection::getUserId, userId)
                        .orderByAsc(UserCollection::getSortOrder)
                        .orderByAsc(UserCollection::getId)
        );
        if (collections == null || collections.isEmpty()) {
            return Collections.emptyList();
        }
        List<UserCollectionPaperRel> rels = userCollectionPaperRelMapper.selectList(
                Wrappers.<UserCollectionPaperRel>lambdaQuery()
                        .eq(UserCollectionPaperRel::getUserId, userId)
        );
        Map<Long, Long> countMap = new HashMap<>();
        if (rels != null) {
            for (UserCollectionPaperRel rel : rels) {
                if (rel.getCollectionId() != null) {
                    countMap.merge(rel.getCollectionId(), 1L, Long::sum);
                }
            }
        }
        return collections.stream()
                .map(c -> CollectionResp.builder()
                        .id(c.getId())
                        .parentId(c.getParentId())
                        .name(c.getName())
                        .sortOrder(c.getSortOrder() != null ? c.getSortOrder() : 0)
                        .paperCount(countMap.getOrDefault(c.getId(), 0L))
                        .createdAt(c.getCreatedAt())
                        .updatedAt(c.getUpdatedAt())
                        .build())
                .collect(Collectors.toList());
    }

    @Transactional(rollbackFor = Exception.class)
    public CollectionResp createCollection(Long userId, CreateCollectionRequest request) {
        if (request == null || !StringUtils.hasText(request.getName())) {
            throw BizException.badRequest("合集名称不能为空");
        }
        String name = truncate(request.getName().trim(), 100);
        Long parentId = (request.getParentId() != null && request.getParentId() > 0)
                ? request.getParentId()
                : null;

        List<UserCollection> existingAll = loadUserCollections(userId);
        Map<Long, UserCollection> byId = toCollectionMap(existingAll);

        if (parentId != null) {
            UserCollection parent = requireOwnedCollection(userId, parentId, byId);
            int parentDepth = computeNodeDepth(parent.getId(), byId);
            if (parentDepth >= MAX_COLLECTION_DEPTH) {
                throw BizException.badRequest("合集最多支持 " + MAX_COLLECTION_DEPTH + " 层嵌套");
            }
        }
        assertSiblingNameUnique(existingAll, parentId, name, null);

        LocalDateTime now = LocalDateTime.now();
        UserCollection entity = new UserCollection();
        entity.setUserId(userId);
        entity.setParentId(parentId);
        entity.setName(name);
        entity.setSortOrder(request.getSortOrder() != null ? request.getSortOrder() : 0);
        entity.setCreatedAt(now);
        entity.setUpdatedAt(now);
        userCollectionMapper.insert(entity);

        return CollectionResp.builder()
                .id(entity.getId())
                .parentId(entity.getParentId())
                .name(entity.getName())
                .sortOrder(entity.getSortOrder())
                .paperCount(0L)
                .createdAt(entity.getCreatedAt())
                .updatedAt(entity.getUpdatedAt())
                .build();
    }

    @Transactional(rollbackFor = Exception.class)
    public CollectionResp updateCollection(Long userId, Long collectionId, UpdateCollectionRequest request) {
        if (request == null) {
            throw BizException.badRequest("请求体不能为空");
        }
        List<UserCollection> existingAll = loadUserCollections(userId);
        Map<Long, UserCollection> byId = toCollectionMap(existingAll);
        UserCollection current = requireOwnedCollection(userId, collectionId, byId);

        boolean changeParent = Boolean.TRUE.equals(request.getMoveToRoot()) || request.getParentId() != null;
        Long nextParentId = current.getParentId();
        if (changeParent) {
            if (Boolean.TRUE.equals(request.getMoveToRoot())
                    || (request.getParentId() != null && request.getParentId() <= 0)) {
                nextParentId = null;
            } else {
                nextParentId = request.getParentId();
            }
        }

        if (changeParent && nextParentId != null) {
            if (Objects.equals(nextParentId, collectionId)) {
                throw BizException.badRequest("不能将合集移动到自身之下");
            }
            UserCollection nextParent = requireOwnedCollection(userId, nextParentId, byId);
            Set<Long> subtreeIds = collectSubtreeIds(collectionId, existingAll);
            if (subtreeIds.contains(nextParent.getId())) {
                throw BizException.badRequest("不能将合集移动到自己的子合集之下");
            }
            int newParentDepth = computeNodeDepth(nextParent.getId(), byId);
            int subtreeExtraDepth = computeSubtreeExtraDepth(collectionId, existingAll);
            if (newParentDepth + 1 + subtreeExtraDepth > MAX_COLLECTION_DEPTH) {
                throw BizException.badRequest("移动后将超过合集最大嵌套层级（" + MAX_COLLECTION_DEPTH + " 层）");
            }
        }

        String nextName = current.getName();
        if (request.getName() != null) {
            if (!StringUtils.hasText(request.getName())) {
                throw BizException.badRequest("合集名称不能为空");
            }
            nextName = truncate(request.getName().trim(), 100);
        }
        if (request.getName() != null || changeParent) {
            assertSiblingNameUnique(existingAll, nextParentId, nextName, collectionId);
        }

        int nextSortOrder = request.getSortOrder() != null
                ? request.getSortOrder()
                : (current.getSortOrder() != null ? current.getSortOrder() : 0);
        LocalDateTime now = LocalDateTime.now();

        LambdaUpdateWrapper<UserCollection> wrapper = Wrappers.<UserCollection>lambdaUpdate()
                .eq(UserCollection::getId, collectionId)
                .eq(UserCollection::getUserId, userId)
                .set(UserCollection::getName, nextName)
                .set(UserCollection::getParentId, nextParentId)
                .set(UserCollection::getSortOrder, nextSortOrder)
                .set(UserCollection::getUpdatedAt, now);
        userCollectionMapper.update(null, wrapper);

        Long paperCount = userCollectionPaperRelMapper.selectCount(
                Wrappers.<UserCollectionPaperRel>lambdaQuery()
                        .eq(UserCollectionPaperRel::getUserId, userId)
                        .eq(UserCollectionPaperRel::getCollectionId, collectionId)
        );
        return CollectionResp.builder()
                .id(collectionId)
                .parentId(nextParentId)
                .name(nextName)
                .sortOrder(nextSortOrder)
                .paperCount(paperCount != null ? paperCount : 0L)
                .createdAt(current.getCreatedAt())
                .updatedAt(now)
                .build();
    }

    @Transactional(rollbackFor = Exception.class)
    public Map<String, Object> deleteCollection(Long userId, Long collectionId) {
        List<UserCollection> existingAll = loadUserCollections(userId);
        Map<Long, UserCollection> byId = toCollectionMap(existingAll);
        requireOwnedCollection(userId, collectionId, byId);

        Set<Long> targetIds = collectSubtreeIds(collectionId, existingAll);
        // 仅删除合集本身与关联关系，绝不删除 user_paper_rel 或 paper_doc
        userCollectionPaperRelMapper.delete(
                Wrappers.<UserCollectionPaperRel>lambdaQuery()
                        .eq(UserCollectionPaperRel::getUserId, userId)
                        .in(UserCollectionPaperRel::getCollectionId, targetIds)
        );
        userCollectionMapper.delete(
                Wrappers.<UserCollection>lambdaQuery()
                        .eq(UserCollection::getUserId, userId)
                        .in(UserCollection::getId, targetIds)
        );

        Map<String, Object> resp = new HashMap<>();
        resp.put("deleted_collection_ids", new ArrayList<>(targetIds));
        resp.put("deleted", true);
        return resp;
    }

    // ==================== 标签 CRUD ====================

    public List<TagResp> listTags(Long userId) {
        List<UserPaperTag> tags = userPaperTagMapper.selectList(
                Wrappers.<UserPaperTag>lambdaQuery()
                        .eq(UserPaperTag::getUserId, userId)
                        .orderByAsc(UserPaperTag::getId)
        );
        if (tags == null || tags.isEmpty()) {
            return Collections.emptyList();
        }
        List<UserPaperTagRel> rels = userPaperTagRelMapper.selectList(
                Wrappers.<UserPaperTagRel>lambdaQuery()
                        .eq(UserPaperTagRel::getUserId, userId)
        );
        Map<Long, Long> countMap = new HashMap<>();
        if (rels != null) {
            for (UserPaperTagRel rel : rels) {
                if (rel.getTagId() != null) {
                    countMap.merge(rel.getTagId(), 1L, Long::sum);
                }
            }
        }
        return tags.stream()
                .map(t -> TagResp.builder()
                        .id(t.getId())
                        .name(t.getName())
                        .color(StringUtils.hasText(t.getColor()) ? t.getColor() : "amber")
                        .paperCount(countMap.getOrDefault(t.getId(), 0L))
                        .createdAt(t.getCreatedAt())
                        .updatedAt(t.getUpdatedAt())
                        .build())
                .collect(Collectors.toList());
    }

    @Transactional(rollbackFor = Exception.class)
    public TagResp createTag(Long userId, CreateTagRequest request) {
        if (request == null || !StringUtils.hasText(request.getName())) {
            throw BizException.badRequest("标签名称不能为空");
        }
        String name = truncate(request.getName().trim(), 64);
        String color = normalizeTagColor(request.getColor());

        List<UserPaperTag> existing = userPaperTagMapper.selectList(
                Wrappers.<UserPaperTag>lambdaQuery().eq(UserPaperTag::getUserId, userId)
        );
        assertTagNameUnique(existing, name, null);

        LocalDateTime now = LocalDateTime.now();
        UserPaperTag entity = new UserPaperTag();
        entity.setUserId(userId);
        entity.setName(name);
        entity.setColor(color);
        entity.setCreatedAt(now);
        entity.setUpdatedAt(now);
        userPaperTagMapper.insert(entity);

        return TagResp.builder()
                .id(entity.getId())
                .name(entity.getName())
                .color(entity.getColor())
                .paperCount(0L)
                .createdAt(entity.getCreatedAt())
                .updatedAt(entity.getUpdatedAt())
                .build();
    }

    @Transactional(rollbackFor = Exception.class)
    public TagResp updateTag(Long userId, Long tagId, UpdateTagRequest request) {
        if (request == null) {
            throw BizException.badRequest("请求体不能为空");
        }
        UserPaperTag existingTag = requireOwnedTag(userId, tagId);
        String nextName = existingTag.getName();
        if (request.getName() != null) {
            if (!StringUtils.hasText(request.getName())) {
                throw BizException.badRequest("标签名称不能为空");
            }
            nextName = truncate(request.getName().trim(), 64);
            List<UserPaperTag> allTags = userPaperTagMapper.selectList(
                    Wrappers.<UserPaperTag>lambdaQuery().eq(UserPaperTag::getUserId, userId)
            );
            assertTagNameUnique(allTags, nextName, tagId);
        }
        String nextColor = request.getColor() != null
                ? normalizeTagColor(request.getColor())
                : (StringUtils.hasText(existingTag.getColor()) ? existingTag.getColor() : "amber");

        LocalDateTime now = LocalDateTime.now();
        userPaperTagMapper.update(null, Wrappers.<UserPaperTag>lambdaUpdate()
                .eq(UserPaperTag::getId, tagId)
                .eq(UserPaperTag::getUserId, userId)
                .set(UserPaperTag::getName, nextName)
                .set(UserPaperTag::getColor, nextColor)
                .set(UserPaperTag::getUpdatedAt, now));

        Long paperCount = userPaperTagRelMapper.selectCount(
                Wrappers.<UserPaperTagRel>lambdaQuery()
                        .eq(UserPaperTagRel::getUserId, userId)
                        .eq(UserPaperTagRel::getTagId, tagId)
        );
        return TagResp.builder()
                .id(tagId)
                .name(nextName)
                .color(nextColor)
                .paperCount(paperCount != null ? paperCount : 0L)
                .createdAt(existingTag.getCreatedAt())
                .updatedAt(now)
                .build();
    }

    @Transactional(rollbackFor = Exception.class)
    public Map<String, Object> deleteTag(Long userId, Long tagId) {
        requireOwnedTag(userId, tagId);
        userPaperTagRelMapper.delete(
                Wrappers.<UserPaperTagRel>lambdaQuery()
                        .eq(UserPaperTagRel::getUserId, userId)
                        .eq(UserPaperTagRel::getTagId, tagId)
        );
        userPaperTagMapper.delete(
                Wrappers.<UserPaperTag>lambdaQuery()
                        .eq(UserPaperTag::getUserId, userId)
                        .eq(UserPaperTag::getId, tagId)
        );
        Map<String, Object> resp = new HashMap<>();
        resp.put("tag_id", tagId);
        resp.put("deleted", true);
        return resp;
    }

    // ==================== 单篇覆盖设置 ====================

    @Transactional(rollbackFor = Exception.class)
    public Map<String, Object> setPaperCollections(Long userId, String paperId, List<Long> rawCollectionIds) {
        paperService.assertUserHasPaper(userId, paperId);
        Set<Long> uniqueIds = normalizePositiveIds(rawCollectionIds);
        assertCollectionsOwnedByUser(userId, uniqueIds);

        userCollectionPaperRelMapper.delete(
                Wrappers.<UserCollectionPaperRel>lambdaQuery()
                        .eq(UserCollectionPaperRel::getUserId, userId)
                        .eq(UserCollectionPaperRel::getPaperId, paperId)
        );
        LocalDateTime now = LocalDateTime.now();
        for (Long collectionId : uniqueIds) {
            UserCollectionPaperRel rel = new UserCollectionPaperRel();
            rel.setUserId(userId);
            rel.setCollectionId(collectionId);
            rel.setPaperId(paperId);
            rel.setCreatedAt(now);
            userCollectionPaperRelMapper.insert(rel);
        }

        Map<String, Object> resp = new HashMap<>();
        resp.put("paper_id", paperId);
        resp.put("collection_ids", new ArrayList<>(uniqueIds));
        return resp;
    }

    @Transactional(rollbackFor = Exception.class)
    public Map<String, Object> setPaperTags(Long userId, String paperId, List<Long> rawTagIds) {
        paperService.assertUserHasPaper(userId, paperId);
        Set<Long> uniqueIds = normalizePositiveIds(rawTagIds);
        assertTagsOwnedByUser(userId, uniqueIds);

        userPaperTagRelMapper.delete(
                Wrappers.<UserPaperTagRel>lambdaQuery()
                        .eq(UserPaperTagRel::getUserId, userId)
                        .eq(UserPaperTagRel::getPaperId, paperId)
        );
        LocalDateTime now = LocalDateTime.now();
        for (Long tagId : uniqueIds) {
            UserPaperTagRel rel = new UserPaperTagRel();
            rel.setUserId(userId);
            rel.setTagId(tagId);
            rel.setPaperId(paperId);
            rel.setCreatedAt(now);
            userPaperTagRelMapper.insert(rel);
        }

        Map<String, Object> resp = new HashMap<>();
        resp.put("paper_id", paperId);
        resp.put("tag_ids", new ArrayList<>(uniqueIds));
        return resp;
    }

    // ==================== 单事务批量整理 ====================

    @Transactional(rollbackFor = Exception.class)
    public BatchOrganizePapersResp batchOrganize(Long userId, BatchOrganizePapersRequest request) {
        if (request == null || request.getPaperIds() == null || request.getPaperIds().isEmpty()) {
            throw BizException.badRequest("paper_ids 不能为空");
        }
        Set<String> uniquePaperIds = new LinkedHashSet<>();
        for (String raw : request.getPaperIds()) {
            if (StringUtils.hasText(raw)) {
                uniquePaperIds.add(raw.trim());
            }
        }
        if (uniquePaperIds.isEmpty()) {
            throw BizException.badRequest("paper_ids 不能为空");
        }
        if (uniquePaperIds.size() > MAX_BATCH_ORGANIZE_SIZE) {
            throw BizException.badRequest("单次最多批量整理 " + MAX_BATCH_ORGANIZE_SIZE + " 篇论文");
        }

        // 批量校验论文存在性与归属权，任一越权/缺失整批事务回滚
        paperService.assertUserHasPaperDocs(userId, uniquePaperIds);

        Set<Long> addColIds = normalizePositiveIds(request.getAddCollectionIds());
        Set<Long> removeColIds = normalizePositiveIds(request.getRemoveCollectionIds());
        Set<Long> addTagIds = normalizePositiveIds(request.getAddTagIds());
        Set<Long> removeTagIds = normalizePositiveIds(request.getRemoveTagIds());

        Set<Long> allColIds = new LinkedHashSet<>(addColIds);
        allColIds.addAll(removeColIds);
        assertCollectionsOwnedByUser(userId, allColIds);

        Set<Long> allTagIds = new LinkedHashSet<>(addTagIds);
        allTagIds.addAll(removeTagIds);
        assertTagsOwnedByUser(userId, allTagIds);

        String targetStatus = StringUtils.hasText(request.getReadingStatus())
                ? PaperService.normalizeReadingStatus(request.getReadingStatus())
                : null;

        LocalDateTime now = LocalDateTime.now();
        List<String> orderedPaperIds = new ArrayList<>(uniquePaperIds);
        List<String> demotedPaperIds = Collections.emptyList();

        if (targetStatus != null) {
            demotedPaperIds = paperService.applyReadingStatusBatch(userId, orderedPaperIds, targetStatus, now);
        }

        if (!removeColIds.isEmpty()) {
            userCollectionPaperRelMapper.delete(
                    Wrappers.<UserCollectionPaperRel>lambdaQuery()
                            .eq(UserCollectionPaperRel::getUserId, userId)
                            .in(UserCollectionPaperRel::getCollectionId, removeColIds)
                            .in(UserCollectionPaperRel::getPaperId, orderedPaperIds)
            );
        }
        if (!addColIds.isEmpty()) {
            List<UserCollectionPaperRel> existing = userCollectionPaperRelMapper.selectList(
                    Wrappers.<UserCollectionPaperRel>lambdaQuery()
                            .eq(UserCollectionPaperRel::getUserId, userId)
                            .in(UserCollectionPaperRel::getCollectionId, addColIds)
                            .in(UserCollectionPaperRel::getPaperId, orderedPaperIds)
            );
            Set<String> existingPairs = new HashSet<>();
            if (existing != null) {
                for (UserCollectionPaperRel r : existing) {
                    existingPairs.add(r.getCollectionId() + ":" + r.getPaperId());
                }
            }
            for (Long colId : addColIds) {
                for (String paperId : orderedPaperIds) {
                    if (existingPairs.add(colId + ":" + paperId)) {
                        UserCollectionPaperRel rel = new UserCollectionPaperRel();
                        rel.setUserId(userId);
                        rel.setCollectionId(colId);
                        rel.setPaperId(paperId);
                        rel.setCreatedAt(now);
                        userCollectionPaperRelMapper.insert(rel);
                    }
                }
            }
        }

        if (!removeTagIds.isEmpty()) {
            userPaperTagRelMapper.delete(
                    Wrappers.<UserPaperTagRel>lambdaQuery()
                            .eq(UserPaperTagRel::getUserId, userId)
                            .in(UserPaperTagRel::getTagId, removeTagIds)
                            .in(UserPaperTagRel::getPaperId, orderedPaperIds)
            );
        }
        if (!addTagIds.isEmpty()) {
            List<UserPaperTagRel> existing = userPaperTagRelMapper.selectList(
                    Wrappers.<UserPaperTagRel>lambdaQuery()
                            .eq(UserPaperTagRel::getUserId, userId)
                            .in(UserPaperTagRel::getTagId, addTagIds)
                            .in(UserPaperTagRel::getPaperId, orderedPaperIds)
            );
            Set<String> existingPairs = new HashSet<>();
            if (existing != null) {
                for (UserPaperTagRel r : existing) {
                    existingPairs.add(r.getTagId() + ":" + r.getPaperId());
                }
            }
            for (Long tagId : addTagIds) {
                for (String paperId : orderedPaperIds) {
                    if (existingPairs.add(tagId + ":" + paperId)) {
                        UserPaperTagRel rel = new UserPaperTagRel();
                        rel.setUserId(userId);
                        rel.setTagId(tagId);
                        rel.setPaperId(paperId);
                        rel.setCreatedAt(now);
                        userPaperTagRelMapper.insert(rel);
                    }
                }
            }
        }

        int readingCount = paperService.countUserReadingPapers(userId);
        return BatchOrganizePapersResp.builder()
                .updatedCount(orderedPaperIds.size())
                .readingCount(readingCount)
                .demotedPaperIds(demotedPaperIds)
                .build();
    }

    // ==================== 内部校验与树计算辅助 ====================

    private List<UserCollection> loadUserCollections(Long userId) {
        List<UserCollection> list = userCollectionMapper.selectList(
                Wrappers.<UserCollection>lambdaQuery().eq(UserCollection::getUserId, userId)
        );
        return list != null ? list : Collections.emptyList();
    }

    private Map<Long, UserCollection> toCollectionMap(List<UserCollection> list) {
        Map<Long, UserCollection> map = new HashMap<>();
        for (UserCollection c : list) {
            if (c.getId() != null) {
                map.put(c.getId(), c);
            }
        }
        return map;
    }

    private UserCollection requireOwnedCollection(Long userId, Long collectionId, Map<Long, UserCollection> userMap) {
        UserCollection owned = userMap.get(collectionId);
        if (owned != null) {
            return owned;
        }
        UserCollection raw = userCollectionMapper.selectById(collectionId);
        if (raw == null) {
            throw BizException.notFound("合集不存在: " + collectionId);
        }
        if (!Objects.equals(raw.getUserId(), userId)) {
            throw BizException.forbidden("无权操作该合集");
        }
        return raw;
    }

    private UserPaperTag requireOwnedTag(Long userId, Long tagId) {
        UserPaperTag tag = userPaperTagMapper.selectById(tagId);
        if (tag == null) {
            throw BizException.notFound("标签不存在: " + tagId);
        }
        if (!Objects.equals(tag.getUserId(), userId)) {
            throw BizException.forbidden("无权操作该标签");
        }
        return tag;
    }

    private void assertCollectionsOwnedByUser(Long userId, Collection<Long> collectionIds) {
        if (collectionIds == null || collectionIds.isEmpty()) {
            return;
        }
        List<UserCollection> rows = userCollectionMapper.selectList(
                Wrappers.<UserCollection>lambdaQuery().in(UserCollection::getId, collectionIds)
        );
        Map<Long, UserCollection> found = new HashMap<>();
        if (rows != null) {
            for (UserCollection row : rows) {
                found.put(row.getId(), row);
            }
        }
        for (Long id : collectionIds) {
            UserCollection col = found.get(id);
            if (col == null) {
                throw BizException.notFound("合集不存在: " + id);
            }
            if (!Objects.equals(col.getUserId(), userId)) {
                throw BizException.forbidden("无权操作他人的合集: " + id);
            }
        }
    }

    private void assertTagsOwnedByUser(Long userId, Collection<Long> tagIds) {
        if (tagIds == null || tagIds.isEmpty()) {
            return;
        }
        List<UserPaperTag> rows = userPaperTagMapper.selectList(
                Wrappers.<UserPaperTag>lambdaQuery().in(UserPaperTag::getId, tagIds)
        );
        Map<Long, UserPaperTag> found = new HashMap<>();
        if (rows != null) {
            for (UserPaperTag row : rows) {
                found.put(row.getId(), row);
            }
        }
        for (Long id : tagIds) {
            UserPaperTag tag = found.get(id);
            if (tag == null) {
                throw BizException.notFound("标签不存在: " + id);
            }
            if (!Objects.equals(tag.getUserId(), userId)) {
                throw BizException.forbidden("无权操作他人的标签: " + id);
            }
        }
    }

    private int computeNodeDepth(Long nodeId, Map<Long, UserCollection> byId) {
        int depth = 1;
        Set<Long> visited = new HashSet<>();
        Long cursor = nodeId;
        while (cursor != null && visited.add(cursor)) {
            UserCollection node = byId.get(cursor);
            if (node == null || node.getParentId() == null) {
                break;
            }
            depth++;
            cursor = node.getParentId();
            if (depth > MAX_COLLECTION_DEPTH + 10) {
                break;
            }
        }
        return depth;
    }

    private Set<Long> collectSubtreeIds(Long rootId, List<UserCollection> all) {
        Map<Long, List<Long>> childrenMap = buildChildrenMap(all);
        Set<Long> result = new LinkedHashSet<>();
        Deque<Long> queue = new ArrayDeque<>();
        queue.add(rootId);
        while (!queue.isEmpty()) {
            Long id = queue.poll();
            if (!result.add(id)) {
                continue;
            }
            List<Long> children = childrenMap.get(id);
            if (children != null) {
                queue.addAll(children);
            }
        }
        return result;
    }

    private int computeSubtreeExtraDepth(Long rootId, List<UserCollection> all) {
        Map<Long, List<Long>> childrenMap = buildChildrenMap(all);
        return computeExtraDepthDfs(rootId, childrenMap, new HashSet<>());
    }

    private int computeExtraDepthDfs(Long nodeId, Map<Long, List<Long>> childrenMap, Set<Long> visited) {
        if (!visited.add(nodeId)) {
            return 0;
        }
        List<Long> children = childrenMap.get(nodeId);
        if (children == null || children.isEmpty()) {
            return 0;
        }
        int maxChild = 0;
        for (Long childId : children) {
            int d = 1 + computeExtraDepthDfs(childId, childrenMap, visited);
            if (d > maxChild) {
                maxChild = d;
            }
        }
        return maxChild;
    }

    private Map<Long, List<Long>> buildChildrenMap(List<UserCollection> all) {
        Map<Long, List<Long>> childrenMap = new HashMap<>();
        for (UserCollection c : all) {
            if (c.getParentId() != null) {
                childrenMap.computeIfAbsent(c.getParentId(), k -> new ArrayList<>()).add(c.getId());
            }
        }
        childrenMap.values().forEach(list -> list.sort(Comparator.nullsLast(Comparator.naturalOrder())));
        return childrenMap;
    }

    private void assertSiblingNameUnique(List<UserCollection> all, Long parentId, String name, Long excludeId) {
        String lower = name.toLowerCase(Locale.ROOT);
        for (UserCollection c : all) {
            if (excludeId != null && Objects.equals(excludeId, c.getId())) {
                continue;
            }
            if (Objects.equals(parentId, c.getParentId())
                    && c.getName() != null
                    && c.getName().trim().toLowerCase(Locale.ROOT).equals(lower)) {
                throw BizException.conflict("同级目录下已存在同名合集: " + name);
            }
        }
    }

    private void assertTagNameUnique(List<UserPaperTag> all, String name, Long excludeId) {
        if (all == null) {
            return;
        }
        String lower = name.toLowerCase(Locale.ROOT);
        for (UserPaperTag t : all) {
            if (excludeId != null && Objects.equals(excludeId, t.getId())) {
                continue;
            }
            if (t.getName() != null && t.getName().trim().toLowerCase(Locale.ROOT).equals(lower)) {
                throw BizException.conflict("已存在同名标签: " + name);
            }
        }
    }

    private String normalizeTagColor(String rawColor) {
        if (!StringUtils.hasText(rawColor)) {
            return "amber";
        }
        String normalized = rawColor.trim().toLowerCase(Locale.ROOT);
        if (!ALLOWED_TAG_COLORS.contains(normalized)) {
            throw BizException.badRequest("不支持的标签颜色: " + rawColor);
        }
        return normalized;
    }

    private Set<Long> normalizePositiveIds(List<Long> rawIds) {
        if (rawIds == null || rawIds.isEmpty()) {
            return Collections.emptySet();
        }
        Set<Long> result = new LinkedHashSet<>();
        for (Long id : rawIds) {
            if (id != null && id > 0) {
                result.add(id);
            }
        }
        return result;
    }

    private String truncate(String val, int maxLen) {
        if (val == null) {
            return null;
        }
        return val.length() <= maxLen ? val : val.substring(0, maxLen);
    }
}
