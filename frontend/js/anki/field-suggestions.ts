import { ankiRequest } from "./anki-connect-client.js";

export function bindAnkiFieldSuggestions() {
    const model = document.querySelector<HTMLInputElement>("#ankiNoteType");
    const url = document.querySelector<HTMLInputElement>("#ankiUrl");
    const models = document.querySelector<HTMLDataListElement>("#ankiNoteTypes");
    const fields = document.querySelector<HTMLDataListElement>("#ankiExportFields");
    const warning = document.getElementById("ankiFieldsUnavailable");
    if (!model || !url || !models || !fields || !warning) return;

    const options = { retries: 0, timeoutMs: 4000 };
    let revision = 0;
    const loadFields = async () => {
        const id = ++revision;
        fields.replaceChildren();
        const name = model.value;
        if (!Array.from(models.options).some(item => item.value === name)) return;
        try {
            const names = await ankiRequest<string[]>(url.value.trim(), "modelFieldNames", { modelName: name }, options);
            if (id !== revision) return;
            fields.replaceChildren(...names.map(field => new Option(field, field)));
            warning.hidden = true;
        } catch {
            if (id === revision) warning.hidden = false;
        }
    };
    let request = 0;
    const loadModels = async () => {
        const id = ++request;
        ++revision;
        models.replaceChildren();
        fields.replaceChildren();
        try {
            const names = await ankiRequest<string[]>(url.value.trim(), "modelNames", {}, options);
            if (id !== request) return;
            models.replaceChildren(...names.map(name => new Option(name, name)));
            warning.hidden = true;
            await loadFields();
        } catch {
            if (id === request) warning.hidden = false;
        }
    };
    model.addEventListener("input", loadFields);
    url.addEventListener("change", loadModels);
    document.querySelector('[data-settings-tab="anki"]')?.addEventListener("click", loadModels);
}
