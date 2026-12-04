import { render } from 'preact';
import { App } from './ui/App';
import './styles.css';
import { store } from './state/store';

// 启动时拉取已保存工程列表(失败不阻塞 UI,比如隐私模式)
store.refreshProjects().catch((err) => console.warn('IndexedDB 不可用:', err));

render(<App />, document.getElementById('app')!);
