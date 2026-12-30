// Generated from Lisp by tools/host-compile.mjs; do not edit.
// Source/emitter SHA-256: 4876335d2bdd9335d545350b356241ac4aea9451041df6a2e2e747794a0ca838
import * as $host from "./runtime.js";
/** @type {any} */let $v0=$host.unassigned;
/** @type {any} */let $v1=$host.unassigned;
/** @type {any} */let $v2=$host.unassigned;
/** @type {any} */let $v3=$host.unassigned;
/** @type {any} */let $v4=$host.unassigned;
/** @type {any} */let $v5=$host.unassigned;
$v0="wdos.view.zoom";
$v1="wdos.view.fullscreen";
$v2=$host.procedure(function(/** @type {any} */$v6){$host.arity(arguments.length,1);return (((/** @type {any} */$v7)=>($v7!==false?$v7:$host.foreignResult((0,$host["hostUndefined"])($v6))))($host.foreignResult((0,$host["hostNull"])($v6)))!==false?false:true);});
$v3=$host.procedure(function(/** @type {any} */$v8,/** @type {any} */$v9){$host.arity(arguments.length,2);return (((($host.foreignResult((0,$host["hostNull"])($v9))!==false?false:true)!==false?$host.foreignResult((0,$host["hostTruth"])(((/** @type {any} */$v10)=>{const $v11=$host.hostGet($v10,"test");return $host.applyDataReceiver($v11,$v10,[$v9]);})((0,$host["hostRegExp"])("^(?:[1-9]|1[0-6])$","u")))):false)!==false?((/** @type {any} */$v12)=>{const $v13=$host.hostGet($v12,"setZoom");return $host.applyDataReceiver($v13,$v12,[(0,$host["hostNumberValue"])($v9)]);})($v8):$host.unspecified),(0,$host["hostUndefinedValue"])());});
$v4=$host.procedure(function(/** @type {any} */$v14){$host.arity(arguments.length,1);return (((/** @type {any} */$v15)=>($v15!==false?$v15:$host.foreignResult((0,$host["hostEqual"])($v14,"false"))))($host.foreignResult((0,$host["hostEqual"])($v14,"true")))!==false?$host.foreignResult((0,$host["hostEqual"])($v14,"true")):$host.foreignResult((0,$host["hostNullValue"])()));});
$v5=$host.procedure(function(/** @type {any} */$v16,/** @type {any} */$v17,/** @type {any} */$v18){$host.arity(arguments.length,3);return ((/** @type {any} */$v19)=>(0,$host["hostNamedCallback"])($host.procedure(function(/** @type {any} */$v20,/** @type {any} */$v21){$host.arity(arguments.length,2);return (($host.foreignResult((0,$host["hostTruth"])((0,$host["hostApplyData"])($v17)))!==false?(0,$host["hostTryData"])($host.procedure(function(){$host.arity(arguments.length,0);return (($host.invoke($host.value($v2),[$v16])!==false?((/** @type {any} */$v22)=>{const $v23=$host.hostGet($v22,"setItem");return $host.applyDataReceiver($v23,$v22,[$v20,$v21]);})($v16):$host.unspecified),(0,$host["hostUndefinedValue"])());}),$host.procedure(function(/** @type {any} */$v24){$host.arity(arguments.length,1);return (($v19!==false?(false!==false?false:$host.unspecified):((($v19=true),$host.unspecified),(0,$host["hostApplyData"])($v18,"View settings could not be saved in this host"))),(0,$host["hostUndefinedValue"])());})):$host.unspecified),(0,$host["hostUndefinedValue"])());}),2,"save"))(false);});
export {$v0 as ZOOM_KEY};
export {$v1 as FULLSCREEN_KEY};
export {$v3 as restoreZoom};
export {$v4 as fullscreenSetting};
export {$v5 as createSaver};
//# sourceMappingURL=view-settings.js.map
