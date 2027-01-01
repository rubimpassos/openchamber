import { StartedThreads } from '../../../threads/StartedThreads';
import { islandHost } from '../dom';
import type { IslandHandle, IslandSink } from '../islandHub';

type Props = React.ComponentProps<typeof StartedThreads>;

export function createStartedThreads(islands: IslandSink) {
    const element = islandHost();
    let handle: IslandHandle | undefined;
    let shown: Props | undefined;
    return {
        element,
        update(props: Props) {
            if (shown && shown.leadId === props.leadId && shown.directory === props.directory && shown.from === props.from) return;
            shown = props;
            const view = <StartedThreads {...props} />;
            if (handle) handle.update(view);
            else handle = islands.mount(element, view);
        },
        dispose() {
            handle?.dispose();
            element.remove();
        },
    };
}
