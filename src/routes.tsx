import { CavesPage } from './pages/CavesPage';
import { EpochsPage } from './pages/EpochsPage';
import { RegistrationPage } from './pages/RegistrationPage';
import { DifferencePage } from './pages/DifferencePage';
import { DiseasePage } from './pages/DiseasePage';
import { ReportPage } from './pages/ReportPage';
import { SolarPage } from './pages/SolarPage';
import { ProfilePage } from './pages/ProfilePage';

export const routes = [
  { path: '/caves', label: '洞窟', component: CavesPage },
  { path: '/epochs', label: '扫描期次', component: EpochsPage },
  { path: '/registration', label: '配准', component: RegistrationPage },
  { path: '/difference', label: '差异分析', component: DifferencePage },
  { path: '/disease', label: '病害标注', component: DiseasePage },
  { path: '/solar', label: '光照模拟', component: SolarPage },
  { path: '/profile', label: '剖面', component: ProfilePage },
  { path: '/report', label: '报告', component: ReportPage },
] as const;
