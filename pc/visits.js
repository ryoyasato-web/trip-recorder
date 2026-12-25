const VISIT_OUTCOMES = {
    normal: "異常なし", issue: "異常あり", done: "実施", planned: "予定", skipped: "見送り"
};
const TRIP_BOUNDARY_LABELS = new Map([["trip-start", "出張開始"], ["trip-end", "出張終了"]]);
const visitReviewRoot = document.getElementById("visit-review");
let visitReview = newVisitReview();
let selectedReviewVisit = "";

function newVisitReview(saved = {}) {
    return {
        purpose: typeof saved?.purpose === "string" ? saved.purpose : "",
        records: { ...saved?.records },
        groups: { ...saved?.groups },
        names: { ...saved?.names }
    };
}

function visitReviewEnabled() {
    return currentMode === "report" && reportStyleSelect.value === "visits";
}

function visitRecordDate(log) {
    const date = parseLogDate(log.time);
    return date ? ymdKey(date) : "";
}

function visitTime(log, withSeconds = false) {
    const time = String(log.time || "").match(/\s(\d{1,2}:\d{2})(:\d{2})?/);
    return time ? time[1] + (withSeconds ? time[2] || "" : "") + (log.timeApprox ? "頃" : "") : "";
}

function visitOrder(log) {
    return (parseLogDate(log.time)?.getTime() ?? Infinity) +
        Number(String(log.time || "").match(/:\d{2}:(\d{2})/)?.[1] || 0) * 1000;
}

function visitRecordBoundary(log) {
    if (log.visitEvent) return log.visitEvent;
    const suffix = movementSuffix(splitTasks(log));
    return suffix === "着" ? "arrival" : suffix === "発" ? "departure" : "";
}

function visitPlace(log) {
    const place = normalizedLocation(log);
    return /^-?\d+(?:\.\d+)?,\s*-?\d+(?:\.\d+)?$/.test(place) ? "" : place;
}

function nearbyLegacyRecord(log, previous) {
    const { anchor, last } = previous;
    return [log.lat, log.lng, anchor.lat, anchor.lng].every(Number.isFinite) &&
        visitOrder(log) - visitOrder(last) <= 90 * 60 * 1000 &&
        haversineMeters(log.lat, log.lng, anchor.lat, anchor.lng) <= 100;
}

function buildReviewVisits(sourceLogs = logs, review = visitReview) {
    const groups = new Map();
    const records = [...sourceLogs].sort((a, b) => visitOrder(a) - visitOrder(b) || Number(a.id) - Number(b.id));
    let legacyGroup;
    for (const log of records) {
        const day = visitRecordDate(log);
        const place = visitPlace(log);
        const boundary = visitRecordBoundary(log);
        const tripLabel = TRIP_BOUNDARY_LABELS.get(boundary);
        const explicitGroup = log.visitId ? `visit:${log.visitId}` : "";
        const followsLegacy = legacyGroup?.day === day && legacyGroup?.place === place &&
            Boolean(day) && boundary !== "arrival" && (Boolean(place) || nearbyLegacyRecord(log, legacyGroup));
        const group = tripLabel ? `trip:${log.id}` :
            review.groups[log.id] || explicitGroup || (followsLegacy ? legacyGroup.group : `record:${log.id}`);
        const key = `${day || "unknown"}/${group}`;
        if (!groups.has(key)) groups.set(key, { key, day, group, tripLabel, records: [] });
        groups.get(key).records.push(log);
        legacyGroup = tripLabel || explicitGroup || boundary === "departure" ? undefined : {
            day, place, group, anchor: followsLegacy ? legacyGroup.anchor : log, last: log
        };
    }
    return [...groups.values()].map(visit => ({
        ...visit,
        name: review.names[visit.key] ?? (visit.records.map(visitPlace).find(Boolean) || "")
    }));
}

function visitTitle(visit) {
    if (visit.tripLabel) return visit.name ? `${visit.tripLabel}（${visit.name}）` : visit.tripLabel;
    return visit.name || "場所未入力";
}

function visitDateLabel(day) {
    if (!day) return "日付不明";
    const [year, month, date] = day.split("-").map(Number);
    const weekday = "日月火水木金土"[new Date(year, month - 1, date).getDay()];
    return `${month}月${date}日(${weekday})`;
}

function visitRange(visit) {
    const times = visit.records.map(log => visitTime(log)).filter(Boolean);
    return times.length > 1 && times[0] !== times.at(-1) ? `${times[0]}–${times.at(-1)}` : times[0] || "時刻不明";
}

function visitWorkDetail(log) {
    return [
        VISIT_OUTCOMES[log.outcome],
        log.issue && `異常　${log.issue}`,
        log.response && `対応　${log.response}`,
        log.result && `結果　${log.result}`
    ].filter(Boolean);
}

function visitDefaultText(log) {
    const boundary = visitRecordBoundary(log);
    const tripLabel = TRIP_BOUNDARY_LABELS.get(boundary);
    const summary = tripLabel ? [tripLabel] : boundary === "arrival" ? ["到着"] : boundary === "departure" ? ["出発"] : [];
    // 予定や見送りの作業名を「交換した」などの完了表現に変換しない。
    const pending = log.outcome === "planned" || log.outcome === "skipped";
    const tasks = splitTasks(log)
        .filter(task => task !== "写真記録" && !/^写真撮影時刻：/.test(task) && !movementSuffix([task]))
        .map(task => pending ? task : actionPhrase(task))
        .filter(Boolean);
    if (!summary.length && !tasks.length && !visitWorkDetail(log).length) return "";
    return [...new Set([...summary, ...tasks, ...visitWorkDetail(log)])].join("\n");
}

function isStandaloneDeparture(visit) {
    return Boolean(visit.name && visit.records.length === 1 && visitRecordBoundary(visit.records[0]) === "departure");
}

function visitRecordOutput(log, standalone) {
    const edited = visitReview.records[log.id] || {};
    const text = edited.text ?? visitDefaultText(log);
    const boundary = visitRecordBoundary(log);
    return {
        text,
        include: edited.include ?? Boolean(text && (standalone || !boundary)),
        time: edited.time ?? Boolean(standalone || (log.keepReportTime && !boundary))
    };
}

function visitWarnings(visit) {
    const warnings = [];
    if (!visit.name && !visit.tripLabel) warnings.push("訪問先の名前を確認");
    if (visit.records.some(record => !visitRecordDate(record))) warnings.push("日時が読み取れない記録あり");
    if (new Set(visit.records.map(visitPlace).filter(Boolean)).size > 1) warnings.push("複数の場所名があるため訪問先を確認");
    const arrivals = visit.records.filter(log => log.visitEvent === "arrival");
    const departures = visit.records.filter(log => log.visitEvent === "departure");
    if (arrivals.length && departures.length && visitOrder(departures[0]) < visitOrder(arrivals[0])) {
        warnings.push("出発時刻が到着より前");
    }
    visit.records.forEach(log => {
        const time = visitTime(log) || "時刻不明";
        if (log.outcome === "planned") warnings.push(`${time}　予定の作業を実施したか確認`);
        if ((log.outcome === "issue" || log.issue) && !log.result) warnings.push(`${time}　異常への対応結果を確認`);
    });
    return warnings;
}

function visitBoundarySummary(visit) {
    if (visit.tripLabel) return `${visit.tripLabel} ${visitRange(visit)}`;
    const arrival = visit.records.find(log => visitRecordBoundary(log) === "arrival");
    const departure = visit.records.findLast(log => visitRecordBoundary(log) === "departure");
    if (isStandaloneDeparture(visit)) return `出発 ${visitTime(departure) || "時刻不明"}`;
    return [
        `到着 ${arrival && visitTime(arrival) || "記録なし"}`,
        `出発 ${departure && visitTime(departure) || "記録なし"}`,
        ...(!arrival || !departure ? [`記録の範囲 ${visitRange(visit)}`] : [])
    ].join("　");
}

function formatVisitReport() {
    const days = new Map();
    for (const visit of buildReviewVisits()) {
        const standaloneDeparture = isStandaloneDeparture(visit);
        const standalone = Boolean(visit.tripLabel) || standaloneDeparture;
        const lines = [];
        let standaloneHeading = Boolean(visit.tripLabel);
        for (const log of visit.records) {
            const output = visitRecordOutput(log, standalone);
            if (!output.include || !output.text.trim()) continue;
            const fragments = output.text.trim().split("\n");
            if (visit.tripLabel && fragments[0] === visit.tripLabel) {
                fragments[0] = visitTitle(visit);
            } else if (standaloneDeparture && fragments[0] === "出発") {
                fragments[0] = reportHeadingPlace(visit.name, ["出発"]);
                standaloneHeading = true;
            }
            const time = output.time && visitTime(log);
            if (time) fragments[0] = `${time}　${fragments[0]}`;
            lines.push(fragments);
        }
        if (!lines.length) continue;
        const name = visit.name || "場所未入力";
        let body;
        if (standaloneHeading) {
            const [heading, ...details] = lines[0];
            body = [heading, ...details.map(line => `　${line}`)].join("\n");
        } else if (lines.length === 1 && lines[0].length === 1) {
            body = `・${name}　${lines[0][0]}`;
        } else {
            body = [`・${name}`, ...lines.flatMap(([first, ...rest]) => [`　- ${first}`, ...rest.map(line => `　　${line}`)])].join("\n");
        }
        if (!days.has(visit.day)) days.set(visit.day, []);
        days.get(visit.day).push(body);
    }
    const purpose = visitReview.purpose.trim();
    const content = [...days].map(([day, items]) => `${visitDateLabel(day)}\n${items.join("\n")}`).join("\n\n");
    return (purpose ? `【出張目的】\n${purpose}\n\n` : "") +
        `【出張内容】\n${content || "（本文に載せる記録がありません）"}\n`;
}

function renderReviewRecord(log, index, standalone) {
    const output = visitRecordOutput(log, standalone);
    const original = [String(log.task || "").trim(), ...visitWorkDetail(log)].filter(Boolean).join("\n");
    const id = escapeHtml(log.id);
    const caption = visitTime(log, true) || "時刻不明";
    return `
        <article class="rounded-xl border border-gray-200 bg-white p-3" data-record="${id}">
            <div class="mb-2 flex flex-wrap items-center justify-between gap-2">
                <strong class="text-sm text-indigo-900">${escapeHtml(caption)}　${escapeHtml(visitPlace(log))}</strong>
                ${index ? '<button type="button" data-action="split" class="text-xs text-indigo-700 underline">ここから訪問を分割</button>' : ""}
            </div>
            <div class="grid gap-3 sm:grid-cols-2">
                <div class="min-w-0 rounded-lg bg-gray-50 p-2">
                    <div class="text-xs font-bold text-gray-600">元記録</div>
                    <div class="whitespace-pre-wrap break-words text-sm">${escapeHtml(original || "（メモなし）")}</div>
                    ${log.photoCount ? `<button type="button" data-action="photos" class="mt-2 text-sm text-indigo-700 underline">写真 ${Number(log.photoCount)||0}枚</button>` : ""}
                </div>
                <div class="min-w-0">
                    <label for="visit-report-${id}" class="text-xs font-bold text-gray-600">報告本文</label>
                    <textarea id="visit-report-${id}" data-field="text" rows="3" class="block w-full rounded border p-2 text-sm">${escapeHtml(output.text)}</textarea>
                    <div class="mt-1 flex flex-wrap gap-x-3 text-xs">
                        <label><input type="checkbox" data-field="include" ${output.include ? "checked" : ""}> 本文に載せる</label>
                        <label><input type="checkbox" data-field="time" ${output.time ? "checked" : ""}> 時刻を残す</label>
                    </div>
                </div>
            </div>
        </article>`;
}

function renderVisitReview() {
    const enabled = visitReviewEnabled();
    visitReviewRoot.classList.toggle("hidden", !enabled);
    document.getElementById("legacy-organize").classList.toggle("hidden", enabled);
    if (!enabled) return;
    const visits = buildReviewVisits();
    const selected = visits.find(visit => visit.key === selectedReviewVisit) || visits[0];
    selectedReviewVisit = selected?.key || "";
    document.getElementById("visit-purpose").value = visitReview.purpose;
    const timeline = document.getElementById("visit-timeline");
    let lastDay;
    timeline.innerHTML = visits.map(visit => {
        const date = visit.day !== lastDay ? `<h3 class="mt-3 text-xs font-bold text-gray-600">${visitDateLabel(visit.day)}</h3>` : "";
        lastDay = visit.day;
        const warnings = visitWarnings(visit).length;
        const chosen = visit === selected;
        return `${date}<button type="button" data-visit="${escapeHtml(visit.key)}" aria-pressed="${chosen}"
            class="mt-1 block w-full rounded-lg border px-3 py-2 text-left text-sm ${chosen ? "border-indigo-500 bg-indigo-50" : "bg-white"}">
            <span class="block text-xs ${chosen ? "text-blue-100" : "text-gray-500"}">${escapeHtml(visitRange(visit))}</span>
            <strong>${escapeHtml(visitTitle(visit))}</strong>
            ${warnings ? `<span class="ml-2 text-xs ${chosen ? "text-amber-100" : "text-amber-800"}">要確認 ${warnings}件</span>` : ""}</button>`;
    }).join("");
    const detail = document.getElementById("visit-detail");
    if (!selected) {
        detail.textContent = "スマホやメモの記録を取り込むと，ここで訪問ごとに編集できます．";
        return;
    }
    const warnings = visitWarnings(selected);
    const standalone = Boolean(selected.tripLabel) || isStandaloneDeparture(selected);
    const sameDay = selected.tripLabel ? [] :
        visits.filter(visit => visit !== selected && !visit.tripLabel && visit.day === selected.day);
    detail.innerHTML = `
        <div class="flex flex-wrap items-end gap-2">
            <label class="flex-1 text-xs font-bold text-gray-600">${selected.tripLabel ? "場所名（任意）" : "訪問先の表示名"}
                <input id="review-visit-name" class="block w-full rounded border p-2 text-sm" value="${escapeHtml(selected.name)}" placeholder="ここに記入">
            </label>
            ${sameDay.length ? `<label class="text-xs font-bold text-gray-600">同日の訪問と結合
                <select id="review-merge-visit" class="block rounded border p-2 text-sm">
                    <option value="">結合先を選択</option>
                    ${sameDay.map(visit => `<option value="${escapeHtml(visit.key)}">${escapeHtml(visitRange(visit))}　${escapeHtml(visit.name || "場所未入力")}</option>`).join("")}
                </select></label>` : ""}
        </div>
        <p class="text-xs text-gray-600">${escapeHtml(visitBoundarySummary(selected))}</p>
        ${warnings.length ? `<ul aria-label="確認が必要な箇所" class="list-disc rounded-lg bg-amber-50 py-2 pl-7 text-xs text-amber-900">
            ${warnings.map(warning => `<li>${escapeHtml(warning)}</li>`).join("")}</ul>` : ""}
        ${selected.records.map((log, index) => renderReviewRecord(log, index, standalone)).join("")}`;
}

function saveVisitReview(refresh = false) {
    if (refresh) renderVisitReview();
    updatePreview();
    saveDraft();
}

visitReviewRoot.addEventListener("click", event => {
    const selector = event.target.closest("button[data-visit]");
    if (selector) {
        selectedReviewVisit = selector.dataset.visit;
        renderVisitReview();
        return;
    }
    const button = event.target.closest("button[data-action]");
    if (!button) return;
    const id = button.closest("[data-record]")?.dataset.record;
    const visit = buildReviewVisits().find(item => item.key === selectedReviewVisit);
    const index = visit?.records.findIndex(log => String(log.id) === id) ?? -1;
    if (index < 0) return;
    if (button.dataset.action === "photos") {
        showPackagePhotosForLogs([visit.records[index]], `${visit.name}　${visitTime(visit.records[index])}`);
        return;
    }
    if (button.dataset.action === "split" && index > 0) {
        const group = `split:${id}`;
        visit.records.slice(index).forEach(log => { visitReview.groups[log.id] = group; });
        selectedReviewVisit = `${visit.day || "unknown"}/${group}`;
        if (visit.name) visitReview.names[selectedReviewVisit] = visit.name;
        saveVisitReview(true);
    }
});

visitReviewRoot.addEventListener("input", event => {
    if (event.target.id === "visit-purpose") {
        visitReview.purpose = event.target.value;
        saveVisitReview();
    } else if (event.target.dataset.field === "text") {
        const id = event.target.closest("[data-record]").dataset.record;
        // 最初の追記時は「本文に載せる」の選択も保持する。
        const include = event.target.closest("[data-record]").querySelector('[data-field="include"]').checked;
        visitReview.records[id] = { ...visitReview.records[id], text: event.target.value, include };
        saveVisitReview();
    }
});

visitReviewRoot.addEventListener("change", event => {
    const field = event.target.dataset.field;
    if (field === "include" || field === "time") {
        const card = event.target.closest("[data-record]");
        const id = card.dataset.record;
        visitReview.records[id] = { ...visitReview.records[id], [field]: event.target.checked };
        if (field === "time" && event.target.checked) {
            visitReview.records[id].include = true;
            card.querySelector('[data-field="include"]').checked = true;
        }
        saveVisitReview();
    } else if (event.target.id === "review-visit-name") {
        visitReview.names[selectedReviewVisit] = event.target.value.trim();
        saveVisitReview(true);
    } else if (event.target.id === "review-merge-visit" && event.target.value) {
        const visits = buildReviewVisits();
        const target = visits.find(visit => visit.key === event.target.value);
        const source = visits.find(visit => visit.key === selectedReviewVisit);
        if (!target || !source || source.day !== target.day) return;
        // 結合先の名前を先に保存し，時刻順が変わっても表示名を維持する。
        visitReview.names[target.key] = target.name || source.name;
        source.records.forEach(log => { visitReview.groups[log.id] = target.group; });
        selectedReviewVisit = target.key;
        saveVisitReview(true);
    }
});
