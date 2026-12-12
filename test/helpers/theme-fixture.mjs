export const themeFixture = `{
  dDkj:(function(e,t,n){
    const u=n("BxtS"),useSyncExternalStore=n("hooks").useSyncExternalStore;
    function h(e){return(0,u.We)(e)}
    t.preference=function(n,l,u){return n??l??u??"system"};
    t.resolve=function(e){
      let t;
      return "system"===e?useSyncExternalStore(h,()=>{t=(0,u.PN)();return t}):e;
    }
  }),gTKF:(function(e,t,n){})
}`;
