import { Redirect } from 'expo-router';
import { useMorrow } from '../engine/context';

export default function Start() {
  const m = useMorrow();
  if (!m.ready) return null;
  return <Redirect href={m.signedIn ? '/inbox' : '/welcome'} />;
}
