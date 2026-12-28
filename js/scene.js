import { ActParser } from '#/lib/act/act-parser.js';

export class SceneController {
    currentActionsGroupIndex = -1;

    constructor(sceneKey, content, actionsHandler, onActionError = undefined, onGroupStart = undefined) {
        this.sceneKey = sceneKey;
        this.actionsHandler = actionsHandler;
        this.onActionError = onActionError || this._defaultActionErrorHandler;
        this.onGroupStart = onGroupStart;

        const parser = new ActParser({ content });
        const parsed = parser.parse();
        this.groups = parsed.groups;
        this.groupIndexMap = parser.groupIndexMap;
    }

    doNextActionsGroup() {
        return this.doActionsGroup(this.currentActionsGroupIndex + 1);
    }

    doActionsGroup(index) {
        if (index < 0 || index >= this.groups.length) return;
        this.currentActionsGroupIndex = index;
        // Checkpoint hook (progress save): fires before the group runs,
        // with the state produced by all previous groups.
        try {
            this.onGroupStart?.(this.sceneKey, index);
        } catch (error) {
            console.error('onGroupStart failed:', error);
        }
        return this._doActionsGroup(index);
    }

    doActionsGroupByKey(key) {
        const index = this.groupIndexMap[String(key)];
        if (index === undefined)
            throw new Error(`Group "${key}" not found`);
        return this.doActionsGroup(index);
    }

    async _doActionsGroup(index) {
        const group = this.groups[index];

        // Groups and actions within a group run strictly sequentially.
        // A failed action does not affect its siblings: its error is isolated
        // and reported via onActionError, then execution continues.
        // Nested groups report their own failures internally and resolve,
        // so they are not reported again here.
        for (let actionIndex = 0; actionIndex < group.actions.length; ++actionIndex) {
            const action = group.actions[actionIndex];
            try {
                await this.actionsHandler(action, {
                    sceneKey: this.sceneKey,
                    groupKey: group.key,
                    actionIndex,
                });
            } catch (error) {
                this.onActionError({
                    sceneKey: this.sceneKey,
                    groupKey: group.key,
                    action,
                    error,
                });
            }
        }
    }

    _defaultActionErrorHandler({ sceneKey, groupKey, action, error }) {
        console.error(`[scene "${sceneKey}"] action "${action.name}" (group [${groupKey}]) failed:`, error);
    }
}
